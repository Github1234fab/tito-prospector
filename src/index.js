#!/usr/bin/env node
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { config, resolveAiProvider } from './config.js';
import { searchProspectsApi } from './apiGouv.js';
import { discoverWebsite, scrapePublicSite } from './siteScraper.js';
import { generatePersonalizedEmail } from './aiWriter.js';
import { sendPlainTextEmail, verifySmtpConnection } from './mailer.js';
import {
  addOptOut,
  appendSentLog,
  getRemainingDailyQuota,
  getStats,
  isAlreadyContacted,
  isOptedOut,
  loadProspects,
  upsertProspect,
} from './store.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const C = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  cyan: '\x1b[36m',
  blue: '\x1b[34m',
};

function parseCliArgs(argv) {
  const args = argv.slice(2);
  let command = 'run';
  const flags = {};
  const positional = [];

  for (const arg of args) {
    if (!arg.startsWith('--') && positional.length === 0 && ['run', 'find', 'review', 'stats', 'test-smtp', 'optout', 'help'].includes(arg)) {
      command = arg;
      continue;
    }
    if (arg.startsWith('--')) {
      const eqIdx = arg.indexOf('=');
      if (eqIdx > -1) {
        flags[arg.slice(2, eqIdx)] = arg.slice(eqIdx + 1);
      } else {
        flags[arg.slice(2)] = true;
      }
    } else {
      positional.push(arg);
    }
  }

  return { command, flags, positional };
}

function printBanner() {
  const quota = getRemainingDailyQuota();
  const ai = resolveAiProvider() || 'NON CONFIGURÉE';
  console.log(`\n${C.bold}${C.cyan}=== Tito Prospector (https://tito-gestion.com) ===${C.reset}`);
  console.log(
    `${C.dim}SMTP: ${config.smtp.fromEmail} (${config.smtp.host}:${config.smtp.port}) | IA: ${ai} | Quota du jour: ${quota.sentToday}/${quota.limit} (max absolu ${config.limits.hardDailyLimit})${C.reset}`
  );
}

function printHelp() {
  console.log(`
${C.bold}Commandes disponibles :${C.reset}
  npm start -- [options]           Recherche + lecture sites + rédaction IA + validation avant envoi
  npm run find -- [options]        Prépare uniquement les brouillons (sans rien envoyer)
  npm run review -- [--dry-run]    Valide et envoie les brouillons en attente un par un
  npm run stats                    Affiche le quota du jour et les statistiques locales
  npm run test-smtp                Vérifie la connexion SMTP Hostinger (${config.smtp.user})
  node src/index.js optout <val>   Ajoute un email ou SIREN à la liste d'exclusion

${C.bold}Options de recherche :${C.reset}
  --target=associations|micro      Cible : associations loi 1901 ou micro-entrepreneurs/indépendants
  --query="mot clé"                Mot-clé (ex: "association sportive", "photographe", "théâtre")
  --dept=69                        Code département (ex: 69, 75, 33)
  --cp=69001                       Code postal exact
  --naf=94.99Z                     Code NAF / APE
  --limit=10                       Nombre max de brouillons à générer sur cette session (défaut: 10)
  --page=1                         Page de résultats API (défaut: 1)
  --dry-run                        Mode simulation : aucun email réel ne sera envoyé

${C.bold}Exemples :${C.reset}
  npm start -- --target=associations --query="association culturelle" --dept=69 --limit=8
  npm start -- --target=micro --query="photographe" --dept=69 --limit=8 --dry-run
  npm run review
`);
}

async function promptSearchParams(rl, flags) {
  let target = flags.target;
  if (target !== 'associations' && target !== 'micro') {
    console.log(`\n${C.bold}Choisis la cible de prospection :${C.reset}`);
    console.log('  1. Associations loi 1901 (trésoriers bénévoles)');
    console.log('  2. Micro-entrepreneurs / indépendants');
    const choice = (await rl.question('Ton choix [1/2] : ')).trim();
    target = choice === '2' ? 'micro' : 'associations';
  }

  let query = typeof flags.query === 'string' ? flags.query : '';
  let departement = typeof flags.dept === 'string' ? flags.dept : '';
  const codePostal = typeof flags.cp === 'string' ? flags.cp : '';
  const naf = typeof flags.naf === 'string' ? flags.naf : '';

  if (!query && !departement && !codePostal && !naf) {
    const defaultHint = target === 'associations' ? 'ex: club sportif, théâtre, musique' : 'ex: photographe, graphiste, consultant';
    query = (await rl.question(`Mot-clé d'activité (${defaultHint}) : `)).trim();
    departement = (await rl.question('Département (ex: 69, 75, ou Entrée pour toute la France) : ')).trim();
  }

  const limitRaw = Number.parseInt(String(flags.limit || '10'), 10);
  const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(limitRaw, config.limits.hardDailyLimit)) : 10;
  const pageRaw = Number.parseInt(String(flags.page || '1'), 10);
  const page = Number.isFinite(pageRaw) ? Math.max(1, pageRaw) : 1;

  return { target, query, departement, codePostal, naf, limit, page };
}

/**
 * Phase 1 : Recherche API gouv + découverte/lecture du site public + rédaction IA en brouillon.
 */
async function findAndDraftProspects(params) {
  const { target, query, departement, codePostal, naf, limit, page } = params;

  if (!resolveAiProvider()) {
    throw new Error(
      'Aucune clé API IA configurée dans .env (GEMINI_API_KEY, OPENAI_API_KEY ou ANTHROPIC_API_KEY).'
    );
  }

  console.log(
    `\n${C.cyan}🔍 Interrogation de recherche-entreprises.api.gouv.fr (${target})...${C.reset}`
  );

  const existing = loadProspects();
  const knownSirens = new Set(existing.map((p) => p.siren).filter(Boolean));
  const draftsCreated = [];

  let currentPage = page;
  const maxPagesToScan = 4;

  while (draftsCreated.length < limit && currentPage < page + maxPagesToScan) {
    const res = await searchProspectsApi({
      target,
      query,
      departement,
      codePostal,
      naf,
      page: currentPage,
      perPage: 25,
    });

    if (currentPage === page) {
      console.log(`${C.dim}   ${res.totalResults} structures trouvées au total dans l'annuaire officiel.${C.reset}`);
    }

    if (!res.prospects.length) break;

    for (const prospect of res.prospects) {
      if (draftsCreated.length >= limit) break;

      if (prospect.siren && knownSirens.has(prospect.siren)) {
        continue;
      }
      if (isOptedOut({ siren: prospect.siren }) || isAlreadyContacted({ siren: prospect.siren })) {
        continue;
      }

      process.stdout.write(`  • ${prospect.name} (${prospect.city || prospect.department || '?'}) ... `);

      // 1. Découverte du site public officiel
      const website = await discoverWebsite(prospect);
      if (!website) {
        console.log(`${C.dim}aucun site public trouvé${C.reset}`);
        prospect.status = 'no_contact';
        upsertProspect(prospect);
        if (prospect.siren) knownSirens.add(prospect.siren);
        continue;
      }

      if (isOptedOut({ website })) {
        console.log(`${C.dim}domaine exclu${C.reset}`);
        continue;
      }

      // 2. Lecture du site public + extraction email public
      const siteData = await scrapePublicSite(website, target);
      if (!siteData.ok || !siteData.bestEmail) {
        console.log(`${C.dim}site lu (${website}) mais pas d'email public${C.reset}`);
        prospect.website = website;
        prospect.status = 'no_contact';
        upsertProspect(prospect);
        if (prospect.siren) knownSirens.add(prospect.siren);
        continue;
      }

      const email = siteData.bestEmail;
      if (isOptedOut({ email, website, siren: prospect.siren }) || isAlreadyContacted({ email, siren: prospect.siren })) {
        console.log(`${C.dim}déjà contacté ou exclu (${email})${C.reset}`);
        continue;
      }

      prospect.website = siteData.finalUrl || website;
      prospect.email = email;
      prospect.allEmailsFound = siteData.emails;
      prospect.siteSummary = {
        title: siteData.title,
        description: siteData.description,
        excerpt: siteData.excerpt,
      };

      // 3. Rédaction IA personnalisée en texte brut
      try {
        const draft = await generatePersonalizedEmail(prospect);
        prospect.draft = draft;
        prospect.status = 'draft';
        upsertProspect(prospect);
        if (prospect.siren) knownSirens.add(prospect.siren);
        draftsCreated.push(prospect);
        console.log(`${C.green}✓ brouillon prêt (${email})${C.reset}`);
      } catch (err) {
        console.log(`${C.red}✗ erreur IA : ${err.message}${C.reset}`);
      }
    }

    if (currentPage >= res.totalPages) break;
    currentPage += 1;
  }

  console.log(`\n${C.bold}${draftsCreated.length} brouillon(s) prêt(s) pour validation.${C.reset}`);
  return draftsCreated;
}

function displayProspectDraft(prospect, index, total) {
  const targetLabel =
    prospect.target === 'associations'
      ? 'Association loi 1901 (trésorier bénévole)'
      : 'Micro-entrepreneur / indépendant';

  console.log(`\n${C.blue}${'─'.repeat(72)}${C.reset}`);
  console.log(`${C.bold}[${index + 1}/${total}] ${prospect.name}${C.reset}  ${C.dim}(${targetLabel})${C.reset}`);
  console.log(`  Ville     : ${prospect.city || '-'} (${prospect.postalCode || prospect.department || '-'}) | NAF: ${prospect.nafCode || '-'}`);
  console.log(`  Site web  : ${prospect.website || '-'}`);
  console.log(`  À         : ${C.bold}${prospect.email}${C.reset}`);
  if (prospect.draft?.personalizationNote) {
    console.log(`  Accroche  : ${C.dim}${prospect.draft.personalizationNote}${C.reset}`);
  }
  console.log(`${C.blue}${'─'.repeat(72)}${C.reset}`);
  console.log(`${C.bold}Objet :${C.reset} ${prospect.draft?.subject || '(vide)'}\n`);
  console.log(prospect.draft?.body || '(vide)');
  console.log(`${C.blue}${'─'.repeat(72)}${C.reset}`);
}

/**
 * Phase 2 : Validation humaine obligatoire avant chaque envoi + respect strict du quota quotidien.
 */
async function reviewAndSendDrafts(rl, { dryRun = config.limits.dryRun } = {}) {
  const prospects = loadProspects();
  const drafts = prospects.filter((p) => p.status === 'draft' && p.email && p.draft);

  if (!drafts.length) {
    console.log(`\n${C.yellow}Aucun brouillon en attente de validation.${C.reset}`);
    return;
  }

  if (dryRun) {
    console.log(`\n${C.yellow}${C.bold}⚠ MODE SIMULATION (--dry-run) ACTIF : aucun email réel ne sera envoyé.${C.reset}`);
  }

  let lastSentTimestamp = 0;

  for (let i = 0; i < drafts.length; i++) {
    const prospect = drafts[i];
    const quota = getRemainingDailyQuota();

    if (!dryRun && quota.remaining <= 0) {
      console.log(
        `\n${C.yellow}${C.bold}🛑 Plafond quotidien atteint (${quota.sentToday}/${quota.limit} mails envoyés aujourd'hui).${C.reset}`
      );
      console.log('Les brouillons restants sont conservés pour demain (lance `npm run review`).');
      break;
    }

    let decided = false;
    while (!decided) {
      displayProspectDraft(prospect, i, drafts.length);
      const qNow = getRemainingDailyQuota();
      console.log(
        `${C.dim}Quota restant aujourd'hui : ${qNow.remaining}/${qNow.limit}${dryRun ? ' [DRY-RUN]' : ''}${C.reset}`
      );
      const action = (
        await rl.question(
          `${C.bold}Action${C.reset} [e]nvoyer  [r]égénérer IA  [m]odifier objet/email  [s]auter  [b]lacklister  [q]uitter : `
        )
      )
        .trim()
        .toLowerCase();

      if (action === 'e') {
        if (!dryRun && lastSentTimestamp > 0) {
          const elapsedSec = Math.floor((Date.now() - lastSentTimestamp) / 1000);
          const waitSec = config.limits.minDelayBetweenEmailsSec - elapsedSec;
          if (waitSec > 0) {
            console.log(`${C.dim}⏳ Pause anti-spam de ${waitSec}s avant envoi...${C.reset}`);
            await sleep(waitSec * 1000);
          }
        }

        try {
          const result = await sendPlainTextEmail({
            to: prospect.email,
            subject: prospect.draft.subject,
            text: prospect.draft.body,
            dryRun,
          });

          prospect.status = dryRun ? 'draft' : 'sent';
          prospect.sentAt = dryRun ? undefined : new Date().toISOString();
          prospect.lastMessageId = result.messageId;
          upsertProspect(prospect);

          appendSentLog({
            prospectId: prospect.id,
            siren: prospect.siren,
            name: prospect.name,
            target: prospect.target,
            to: prospect.email,
            subject: prospect.draft.subject,
            messageId: result.messageId,
            dryRun,
          });

          if (!dryRun) lastSentTimestamp = Date.now();
          console.log(
            dryRun
              ? `${C.yellow}✓ Simulation OK (non envoyé) -> ${prospect.email}${C.reset}`
              : `${C.green}✓ Envoyé via Hostinger SMTP -> ${prospect.email} (${result.messageId})${C.reset}`
          );
          decided = true;
        } catch (err) {
          console.log(`${C.red}✗ Échec envoi SMTP : ${err.message}${C.reset}`);
        }
      } else if (action === 'r') {
        const note = (await rl.question('Consigne pour l’IA (optionnel, ex: "plus court") : ')).trim();
        try {
          console.log(`${C.dim}Régénération en cours...${C.reset}`);
          prospect.draft = await generatePersonalizedEmail(prospect, note);
          upsertProspect(prospect);
        } catch (err) {
          console.log(`${C.red}✗ Erreur IA : ${err.message}${C.reset}`);
        }
      } else if (action === 'm') {
        const newEmail = (await rl.question(`Nouvel email destinataire (Entrée pour garder ${prospect.email}) : `)).trim();
        if (newEmail) prospect.email = newEmail;
        const newSubject = (await rl.question(`Nouvel objet (Entrée pour garder actuel) : `)).trim();
        if (newSubject) prospect.draft.subject = newSubject;
        upsertProspect(prospect);
      } else if (action === 's') {
        prospect.status = 'skipped';
        upsertProspect(prospect);
        console.log(`${C.dim}→ Prospect ignoré.${C.reset}`);
        decided = true;
      } else if (action === 'b') {
        prospect.status = 'optout';
        upsertProspect(prospect);
        addOptOut({ email: prospect.email, website: prospect.website, siren: prospect.siren, reason: 'review_blacklist' });
        console.log(`${C.yellow}→ Ajouté définitivement à la liste d'exclusion.${C.reset}`);
        decided = true;
      } else if (action === 'q') {
        console.log(`${C.dim}Session mise en pause. Tous les brouillons sont sauvegardés.${C.reset}`);
        return;
      } else {
        console.log('Choix non reconnu. Tape e, r, m, s, b ou q.');
      }
    }
  }
}

async function main() {
  const { command, flags, positional } = parseCliArgs(process.argv);
  const dryRun = Boolean(flags['dry-run']) || config.limits.dryRun;

  printBanner();

  if (command === 'help' || flags.help) {
    printHelp();
    return;
  }

  if (command === 'stats') {
    const stats = getStats();
    console.log(`\n${C.bold}Statistiques Tito Prospector :${C.reset}`);
    console.log(`  Envoyés aujourd'hui : ${C.bold}${stats.quota.sentToday} / ${stats.quota.limit}${C.reset} (restant : ${stats.quota.remaining})`);
    console.log(`  Total envoyés       : ${stats.totalSentAllTime}`);
    console.log(`  Brouillons prêts    : ${stats.byStatus.draft || 0}`);
    console.log(`  Ignorés / sans mail : ${(stats.byStatus.skipped || 0) + (stats.byStatus.no_contact || 0)}`);
    console.log(`  Liste d'exclusion   : ${stats.optoutCount} entrées`);
    console.log(`  Répartition cibles  : associations=${stats.byTarget.associations || 0}, micro=${stats.byTarget.micro || 0}\n`);
    return;
  }

  if (command === 'test-smtp') {
    console.log(`\n${C.cyan}Test de connexion SMTP Hostinger...${C.reset}`);
    try {
      const info = await verifySmtpConnection();
      console.log(
        `${C.green}✓ Connexion SMTP réussie sur ${info.host}:${info.port} (compte ${info.user}).${C.reset}\n`
      );
    } catch (err) {
      console.log(`${C.red}✗ Échec de connexion SMTP : ${err.message}${C.reset}\n`);
      process.exitCode = 1;
    }
    return;
  }

  if (command === 'optout') {
    const val = positional[0];
    if (!val) {
      console.log('Usage : node src/index.js optout <email_ou_siren>');
      return;
    }
    if (val.includes('@')) addOptOut({ email: val, reason: 'cli_optout' });
    else addOptOut({ siren: val, reason: 'cli_optout' });
    console.log(`${C.green}✓ "${val}" ajouté à la liste d'exclusion (data/optout.json).${C.reset}\n`);
    return;
  }

  const rl = readline.createInterface({ input, output });
  try {
    if (command === 'find') {
      const params = await promptSearchParams(rl, flags);
      await findAndDraftProspects(params);
      console.log(`Lance ${C.bold}npm run review${C.reset} pour valider et envoyer les brouillons.\n`);
    } else if (command === 'review') {
      await reviewAndSendDrafts(rl, { dryRun });
    } else {
      // command === 'run'
      const params = await promptSearchParams(rl, flags);
      await findAndDraftProspects(params);
      await reviewAndSendDrafts(rl, { dryRun });
    }
  } finally {
    rl.close();
  }
}

main().catch((err) => {
  console.error(`\n${C.red}Erreur fatale : ${err.message}${C.reset}\n`);
  process.exit(1);
});

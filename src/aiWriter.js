import { config, resolveAiProvider } from './config.js';

/**
 * Nettoie toute trace éventuelle de Markdown pour garantir un texte brut pur.
 */
function sanitizePlainText(text) {
  if (!text) return '';
  return text
    .replace(/\r\n/g, '\n')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/(^|\s)\*(?!\s)(.*?)(?<!\s)\*(?=\s|[.,!?;:]|$)/g, '$1$2')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1 ($2)')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function buildSystemPrompt(target) {
  const targetBrief =
    target === 'associations'
      ? `CIBLE : Associations loi 1901 (en particulier les trésoriers bénévoles ou membres du bureau).
PROBLÈME COURANT : Tenir la trésorerie associative sur Excel entre deux soirées, suivre les cotisations, dépenses, justificatifs et préparer le bilan financier pour l'assemblée générale sans être comptable.
ANGLE TITO : Tito (https://tito-gestion.com) est un outil français pensé pour la comptabilité sans jargon : import bancaire simple, catégorisation rapide des recettes/dépenses et bilan clair prêt pour l'AG, sans vocabulaire comptable indigeste.`
      : `CIBLE : Micro-entrepreneurs et indépendants (consultants, artisans, créatifs, professions libérales, freelances).
PROBLÈME COURANT : Perdre du temps sur des tableurs ou des logiciels comptables trop lourds juste pour suivre ses encaissements, ses charges, son chiffre d'affaires et son livre des recettes.
ANGLE TITO : Tito (https://tito-gestion.com) est un outil français de comptabilité sans jargon pensé pour les indépendants : import bancaire rapide, catégorisation simple et suivi clair de la trésorerie et des recettes en quelques minutes par mois.`;

  return `Tu es Fabien Marceau, créateur de Tito (https://tito-gestion.com), un logiciel français de comptabilité sans jargon.
Tu rédiges un email de prospection B2B / associatif en FRANÇAIS, en TEXTE BRUT uniquement.

${targetBrief}

RÈGLES STRICTES DE RÉDACTION :
1. TEXTE BRUT UNIQUEMENT : zéro Markdown (pas de **gras**, pas de *italique*, pas de # titre, pas de puces complexes, pas d'emojis).
2. FORMAT COURT ET HUMAIN : 80 à 125 mots maximum pour le corps du mail. Ton direct, sobre, bienveillant, d'humain à humain (comme un mail écrit à la main depuis sa boîte mail).
3. PERSONNALISATION RÉELLE : mentionne un élément concret et factuel issu du site public ou de l'activité du prospect (ex : leur domaine, leur ville, un événement ou service vu sur leur site). N'invente RIEN qui ne figure pas dans les informations fournies.
4. ANTI-SPAM : évite les mots commerciaux agressifs ("révolutionnaire", "gratuit à vie", "offre exceptionnelle", "boostez", "cliquez ici", "100%"). Pas de liens raccourcis. Cite simplement https://tito-gestion.com une seule fois, naturellement.
5. APPEL À L'ACTION DOUX : propose simplement de jeter un œil ou de répondre si le sujet est d'actualité (pas de lien Calendly intrusif).
6. TRANSPARENCE / DÉSINSCRIPTION : termine par une courte phrase polie après la signature, par ex. "Si ce n'est pas pertinent pour vous, un simple « non » suffit et je ne vous recontacterai plus."
7. OBJET : court (4 à 8 mots), sobre, en minuscules naturelles (pas de MAJUSCULES criardes, pas de point d'exclamation), en lien avec leur structure.

FORMAT DE SORTIE :
Réponds UNIQUEMENT avec un objet JSON valide, sans bloc de code autour, avec exactement ces 3 clés :
{
  "subject": "objet court et naturel",
  "body": "corps complet de l'email en texte brut avec sauts de ligne \\n",
  "personalization_note": "courte phrase expliquant l'accroche personnalisée choisie"
}`;
}

function buildUserPrompt(prospect, extraInstruction = '') {
  const lines = [
    `Structure : ${prospect.name}`,
    prospect.target === 'associations' ? 'Type : Association loi 1901' : 'Type : Micro-entreprise / Indépendant',
    prospect.city ? `Ville : ${prospect.city} (${prospect.postalCode || prospect.department || ''})` : '',
    prospect.nafCode ? `Code NAF : ${prospect.nafCode}` : '',
    prospect.leaderName ? `Dirigeant / contact officiel : ${prospect.leaderName}${prospect.leaderRole ? ` (${prospect.leaderRole})` : ''}` : '',
    prospect.website ? `Site public : ${prospect.website}` : '',
    prospect.email ? `Email destinataire : ${prospect.email}` : '',
    prospect.siteSummary?.title ? `Titre du site : ${prospect.siteSummary.title}` : '',
    prospect.siteSummary?.description ? `Description du site : ${prospect.siteSummary.description}` : '',
    prospect.siteSummary?.excerpt ? `\nContenu lu sur le site public :\n${prospect.siteSummary.excerpt.slice(0, 2200)}` : '',
    extraInstruction ? `\nConsigne supplémentaire de Fabien pour cette version : ${extraInstruction}` : '',
  ].filter(Boolean);

  return lines.join('\n');
}

function extractJsonObject(rawText) {
  const trimmed = (rawText || '').trim();
  // Tente un parse direct
  try {
    return JSON.parse(trimmed);
  } catch {
    // Cherche le premier bloc {...}
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(trimmed.slice(start, end + 1));
    }
    throw new Error(`Réponse IA non JSON : ${trimmed.slice(0, 200)}`);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function callGemini(systemPrompt, userPrompt) {
  const { geminiApiKey, geminiModel } = config.ai;
  const candidateModels = [...new Set([geminiModel, 'gemini-3.8-flash-lite', 'gemini-2.5-flash-lite'])];
  let lastError = null;

  for (const model of candidateModels) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(geminiApiKey)}`;

    for (let attempt = 1; attempt <= 3; attempt++) {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          generationConfig: {
            temperature: 0.65,
            responseMimeType: 'application/json',
          },
        }),
      });

      if (res.ok) {
        const data = await res.json();
        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
        return extractJsonObject(text);
      }

      const errText = await res.text().catch(() => '');
      lastError = new Error(`Gemini API (${model}) HTTP ${res.status}: ${errText.slice(0, 220)}`);

      // Retry automatique en cas de pic de charge temporaire (503 / 429 / 500)
      if ((res.status === 503 || res.status === 429 || res.status === 500) && attempt < 3) {
        await sleep(attempt * 2500);
        continue;
      }

      // Si 404 ou toujours 503 après 3 tentatives, on tente le modèle de secours suivant
      if (res.status === 404 || res.status === 503 || res.status === 429) {
        break;
      }

      throw lastError;
    }
  }

  throw lastError || new Error('Gemini API indisponible.');
}

async function callOpenAI(systemPrompt, userPrompt) {
  const { openaiApiKey, openaiModel } = config.ai;
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${openaiApiKey}`,
    },
    body: JSON.stringify({
      model: openaiModel,
      temperature: 0.65,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`OpenAI API HTTP ${res.status}: ${errText.slice(0, 250)}`);
  }

  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content || '';
  return extractJsonObject(text);
}

async function callAnthropic(systemPrompt, userPrompt) {
  const { anthropicApiKey, anthropicModel } = config.ai;
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': anthropicApiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: anthropicModel,
      max_tokens: 700,
      temperature: 0.65,
      system: systemPrompt,
      messages: [{ role: 'user', content: userPrompt }],
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Anthropic API HTTP ${res.status}: ${errText.slice(0, 250)}`);
  }

  const data = await res.json();
  const text = data?.content?.[0]?.text || '';
  return extractJsonObject(text);
}

/**
 * Rédige un email personnalisé en texte brut pour un prospect donné.
 * @param {object} prospect
 * @param {string} [extraInstruction]
 */
export async function generatePersonalizedEmail(prospect, extraInstruction = '') {
  const provider = resolveAiProvider();
  if (!provider) {
    throw new Error(
      'Aucune clé API IA configurée dans .env (GEMINI_API_KEY, OPENAI_API_KEY ou ANTHROPIC_API_KEY).'
    );
  }

  const systemPrompt = buildSystemPrompt(prospect.target);
  const userPrompt = buildUserPrompt(prospect, extraInstruction);

  let parsed;
  if (provider === 'gemini') parsed = await callGemini(systemPrompt, userPrompt);
  else if (provider === 'openai') parsed = await callOpenAI(systemPrompt, userPrompt);
  else parsed = await callAnthropic(systemPrompt, userPrompt);

  const subject = sanitizePlainText(parsed.subject || '').replace(/\n+/g, ' ').slice(0, 120);
  const body = sanitizePlainText(parsed.body || '');
  const personalizationNote = sanitizePlainText(parsed.personalization_note || '');

  if (!subject || !body) {
    throw new Error("L'IA a renvoyé un objet ou un corps d'email vide.");
  }

  return {
    provider,
    subject,
    body,
    personalizationNote,
    generatedAt: new Date().toISOString(),
  };
}

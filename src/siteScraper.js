import { config } from './config.js';

const USER_AGENT = 'Mozilla/5.0 (compatible; TitoProspector/1.0; +https://tito-gestion.com)';
const FETCH_TIMEOUT_MS = 9000;

// Annuaires, réseaux sociaux et sites gouvernementaux à ignorer lors de la recherche du site officiel
const IGNORED_DOMAINS = [
  'societe.com',
  'pappers.fr',
  'verif.com',
  'infogreffe.fr',
  'pagesjaunes.fr',
  'manageo.fr',
  'annuaire-entreprises.data.gouv.fr',
  'data.gouv.fr',
  'journal-officiel.gouv.fr',
  'net1901.org',
  'asso-info.fr',
  'repertoiredesassociations.fr',
  'ia-asso.fr',
  'asso1901.com',
  'annuaire-associations.fr',
  'jo-association.info',
  'infonet.fr',
  'rubypayeur.com',
  'gralon.net',
  'helloasso.com',
  'assoconnect.com',
  'facebook.com',
  'instagram.com',
  'linkedin.com',
  'twitter.com',
  'x.com',
  'youtube.com',
  'tiktok.com',
  'wikipedia.org',
  'google.com',
  'google.fr',
  'bing.com',
  'duckduckgo.com',
  'yelp.fr',
  'tripadvisor.fr',
  'mappy.com',
  'kompass.com',
  'bilansgratuits.fr',
  'score3.fr',
  'entreprises.lefigaro.fr',
];

// Domaines / préfixes d'emails techniques ou non pertinents à exclure
const IGNORED_EMAIL_PATTERNS = [
  /noreply|no-reply|ne-pas-repondre|donotreply/i,
  /^(webmaster|postmaster|hostmaster|abuse|dpo|rgpd|privacy|security|mailer-daemon)@/i,
  /@(example\.com|domain\.com|sentry\.io|wixpress\.com|wordpress\.com|squarespace\.com|ovh\.net|gandi\.net|cloudflare\.com|google\.com|gstatic\.com|w3\.org)$/i,
  /\.(png|jpg|jpeg|gif|svg|webp|css|js|pdf)$/i,
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isIgnoredDomain(urlStr) {
  try {
    const hostname = new URL(urlStr).hostname.toLowerCase().replace(/^www\./, '');
    return IGNORED_DOMAINS.some((d) => hostname === d || hostname.endsWith(`.${d}`));
  } catch {
    return true;
  }
}

async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      ...options,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'fr-FR,fr;q=0.9',
        ...(options.headers || {}),
      },
      signal: controller.signal,
    });
    return res;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Recherche l'URL du site public officiel d'une structure.
 * Ordre de priorité : Brave Search API -> Serper API -> DuckDuckGo HTML public.
 * @param {object} prospect
 * @returns {Promise<string | null>}
 */
export async function discoverWebsite(prospect) {
  const cleanName = (prospect.shortName || prospect.name || '')
    .replace(/\([^)]*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const city = (prospect.city || '').trim();
  const query = `${cleanName} ${city}`.trim();

  if (!query) return null;

  // 1. Brave Search API (si configurée)
  if (config.search.braveApiKey) {
    try {
      const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=5&country=FR&search_lang=fr`;
      const res = await fetchWithTimeout(url, {
        headers: {
          Accept: 'application/json',
          'X-Subscription-Token': config.search.braveApiKey,
        },
      });
      if (res.ok) {
        const data = await res.json();
        const items = data?.web?.results || [];
        const match = items.find((item) => item.url && !isIgnoredDomain(item.url));
        if (match?.url) return normalizeRootUrl(match.url);
      }
    } catch {
      // Fallback silencieux
    }
  }

  // 2. Serper.dev API (si configurée)
  if (config.search.serperApiKey) {
    try {
      const res = await fetchWithTimeout('https://google.serper.dev/search', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-KEY': config.search.serperApiKey,
        },
        body: JSON.stringify({ q: query, gl: 'fr', hl: 'fr', num: 5 }),
      });
      if (res.ok) {
        const data = await res.json();
        const items = data?.organic || [];
        const match = items.find((item) => item.link && !isIgnoredDomain(item.link));
        if (match?.link) return normalizeRootUrl(match.link);
      }
    } catch {
      // Fallback silencieux
    }
  }

  // 3. Fallback public léger : DuckDuckGo HTML
  try {
    const ddgUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
    const res = await fetchWithTimeout(ddgUrl);
    if (!res.ok) return null;
    const html = await res.text();

    // Extraire les liens de résultats DuckDuckGo (uddg=...)
    const links = [];
    const uddgRegex = /uddg=([^&"']+)/g;
    let m;
    while ((m = uddgRegex.exec(html)) !== null) {
      try {
        const decoded = decodeURIComponent(m[1]);
        if (decoded.startsWith('http://') || decoded.startsWith('https://')) {
          links.push(decoded);
        }
      } catch {
        // ignore
      }
    }

    // Fallback href directs si format différent
    if (links.length === 0) {
      const hrefRegex = /class="result__a"[^>]*href="(https?:\/\/[^"]+)"/g;
      while ((m = hrefRegex.exec(html)) !== null) {
        links.push(m[1]);
      }
    }

    await sleep(600);
    const match = links.find((u) => !isIgnoredDomain(u));
    return match ? normalizeRootUrl(match) : null;
  } catch {
    return null;
  }
}

function normalizeRootUrl(urlStr) {
  try {
    const parsed = new URL(urlStr);
    return `${parsed.protocol}//${parsed.hostname}`;
  } catch {
    return urlStr;
  }
}

/**
 * Décode quelques entités HTML courantes et nettoie le HTML en texte brut lisible.
 */
function htmlToCleanText(html) {
  if (!html) return '';
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|h1|h2|h3|h4|li|br|tr|section|article)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&eacute;/gi, 'é')
    .replace(/&egrave;/gi, 'è')
    .replace(/&agrave;/gi, 'à')
    .replace(/&ccedil;/gi, 'ç')
    .replace(/&ecirc;/gi, 'ê')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

function extractTitleAndMeta(html) {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? htmlToCleanText(titleMatch[1]).slice(0, 140) : '';

  const descMatch =
    html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i) ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i);
  const description = descMatch ? htmlToCleanText(descMatch[1]).slice(0, 260) : '';

  return { title, description };
}

/**
 * Extrait les adresses email publiques visibles dans le HTML (mailto: et texte).
 */
function extractEmailsFromHtml(html) {
  if (!html) return [];
  const found = new Set();

  // 1. Liens mailto:
  const mailtoRegex = /mailto:([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/gi;
  let m;
  while ((m = mailtoRegex.exec(html)) !== null) {
    found.add(m[1].toLowerCase().trim());
  }

  // 2. Emails en clair dans le texte visible
  const text = htmlToCleanText(html);
  const emailRegex = /\b([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/g;
  while ((m = emailRegex.exec(text)) !== null) {
    found.add(m[1].toLowerCase().trim());
  }

  return [...found].filter((email) => {
    if (email.length > 80) return false;
    return !IGNORED_EMAIL_PATTERNS.some((re) => re.test(email));
  });
}

/**
 * Score les emails trouvés pour prioriser le bon interlocuteur selon la cible.
 */
function pickBestEmail(emails, siteHostname, target) {
  if (!emails.length) return null;

  const cleanHost = (siteHostname || '').replace(/^www\./, '').toLowerCase();

  const scoreEmail = (email) => {
    let score = 0;
    const [local, domain] = email.split('@');

    // Bonus si l'email appartient au domaine du site
    if (cleanHost && domain && (domain === cleanHost || cleanHost.endsWith(`.${domain}`))) {
      score += 30;
    }

    if (target === 'associations') {
      if (/tresor|compta|finance/i.test(local)) score += 50;
      else if (/bureau|president|secretar|asso|contact|bonjour|info/i.test(local)) score += 25;
    } else {
      if (/contact|bonjour|hello|info/i.test(local)) score += 30;
      else if (/^[a-z]+(\.[a-z]+)?$/i.test(local)) score += 25; // prénom@domaine
    }

    return score;
  };

  return [...emails].sort((a, b) => scoreEmail(b) - scoreEmail(a))[0];
}

/**
 * Trouve jusqu'à 3 pages internes pertinentes (contact, mentions légales, bureau, à propos).
 */
function findRelevantInternalLinks(html, baseUrl) {
  const relevantKeywords = /contact|mention|legal|propos|about|bureau|equipe|association|qui-sommes/i;
  const links = new Set();
  const base = new URL(baseUrl);

  const hrefRegex = /href=["']([^"'#]+)["']/gi;
  let m;
  while ((m = hrefRegex.exec(html)) !== null) {
    const rawHref = m[1].trim();
    if (!rawHref || rawHref.startsWith('mailto:') || rawHref.startsWith('tel:') || rawHref.startsWith('javascript:')) {
      continue;
    }
    try {
      const resolved = new URL(rawHref, base.origin);
      if (resolved.hostname !== base.hostname) continue;
      if (resolved.pathname === '/' || resolved.pathname === base.pathname) continue;
      if (/\.(pdf|jpg|jpeg|png|gif|zip|css|js|xml)$/i.test(resolved.pathname)) continue;
      if (relevantKeywords.test(resolved.pathname)) {
        links.add(resolved.href);
      }
    } catch {
      // ignore invalid URL
    }
  }

  return [...links].slice(0, 3);
}

/**
 * Lit le site public d'un prospect (accueil + pages contact / mentions légales / à propos)
 * pour extraire un résumé textuel exploitable par l'IA + l'email public de contact.
 *
 * @param {string} websiteUrl
 * @param {'associations' | 'micro'} target
 */
export async function scrapePublicSite(websiteUrl, target) {
  const normalizedUrl = websiteUrl.startsWith('http') ? websiteUrl : `https://${websiteUrl}`;
  let baseHost = '';
  try {
    baseHost = new URL(normalizedUrl).hostname;
  } catch {
    return { ok: false, error: 'URL invalide' };
  }

  try {
    const homeRes = await fetchWithTimeout(normalizedUrl);
    if (!homeRes.ok) {
      return { ok: false, error: `HTTP ${homeRes.status}` };
    }

    const contentType = homeRes.headers.get('content-type') || '';
    if (!contentType.includes('text/html') && !contentType.includes('application/xhtml')) {
      return { ok: false, error: `Contenu non HTML (${contentType})` };
    }

    const homeHtml = await homeRes.text();
    const { title, description } = extractTitleAndMeta(homeHtml);
    const homeText = htmlToCleanText(homeHtml).slice(0, 2200);
    const allEmails = new Set(extractEmailsFromHtml(homeHtml));

    const extraTexts = [];
    const internalLinks = findRelevantInternalLinks(homeHtml, homeRes.url || normalizedUrl);

    for (const subUrl of internalLinks) {
      try {
        await sleep(300);
        const subRes = await fetchWithTimeout(subUrl);
        if (!subRes.ok) continue;
        const subHtml = await subRes.text();
        for (const email of extractEmailsFromHtml(subHtml)) {
          allEmails.add(email);
        }
        const subText = htmlToCleanText(subHtml).slice(0, 800);
        if (subText) {
          extraTexts.push(`[${new URL(subUrl).pathname}] ${subText}`);
        }
      } catch {
        // Ignorer une sous-page en échec
      }
    }

    const emails = [...allEmails];
    const bestEmail = pickBestEmail(emails, baseHost, target);

    const combinedExcerpt = [
      title ? `Titre : ${title}` : '',
      description ? `Description : ${description}` : '',
      homeText ? `Extrait accueil : ${homeText.slice(0, 1400)}` : '',
      extraTexts.length ? `Pages internes : ${extraTexts.join('\n').slice(0, 1200)}` : '',
    ]
      .filter(Boolean)
      .join('\n')
      .slice(0, 3000);

    return {
      ok: true,
      finalUrl: homeRes.url || normalizedUrl,
      title,
      description,
      excerpt: combinedExcerpt,
      emails,
      bestEmail,
    };
  } catch (err) {
    return {
      ok: false,
      error: err?.name === 'AbortError' ? 'Timeout' : err?.message || 'Erreur réseau',
    };
  }
}

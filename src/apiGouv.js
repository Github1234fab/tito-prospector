/**
 * Client pour l'API publique officielle Recherche d'entreprises (DINUM / INSEE / RNA)
 * Documentation : https://recherche-entreprises.api.gouv.fr/docs/
 * Gratuite, sans clé API, limite officielle : 7 requêtes / seconde.
 */

const API_BASE = 'https://recherche-entreprises.api.gouv.fr/search';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Normalise un résultat brut de l'API en objet prospect structuré.
 * @param {any} raw
 * @param {'associations' | 'micro'} target
 */
function normalizeEntity(raw, target) {
  const siege = raw.siege || {};
  const complements = raw.complements || {};
  const dirigeants = Array.isArray(raw.dirigeants) ? raw.dirigeants : [];

  const primaryLeader = dirigeants.find((d) => d.type_dirigeant === 'personne physique') || dirigeants[0] || null;
  const leaderName = primaryLeader
    ? [primaryLeader.prenoms, primaryLeader.nom].filter(Boolean).join(' ').trim()
    : '';
  const leaderRole = primaryLeader?.qualite || '';

  return {
    id: raw.siren || siege.siret || `${target}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    target, // 'associations' | 'micro'
    siren: raw.siren || '',
    siret: siege.siret || '',
    rna: complements.identifiant_association || '',
    name: raw.nom_complet || raw.nom_raison_sociale || siege.nom_commercial || 'Structure sans nom',
    shortName: raw.nom_raison_sociale || raw.nom_complet || '',
    nafCode: raw.activite_principale || siege.activite_principale || '',
    natureJuridique: raw.nature_juridique || '',
    city: siege.libelle_commune || '',
    postalCode: siege.code_postal || '',
    department: siege.departement || '',
    address: siege.adresse || '',
    createdAtApi: raw.date_creation || '',
    leaderName,
    leaderRole,
    website: null,
    email: null,
    siteSummary: null,
    status: 'new', // new | draft | sent | skipped | optout | no_contact
    draft: null,
    fetchedAt: new Date().toISOString(),
  };
}

/**
 * Interroge recherche-entreprises.api.gouv.fr selon la cible choisie.
 *
 * @param {object} options
 * @param {'associations' | 'micro'} options.target
 * @param {string} [options.query]       Mot-clé libre (ex: "théâtre", "photographe", "association sportive")
 * @param {string} [options.departement] Code département (ex: "69", "75", "33")
 * @param {string} [options.codePostal]  Code postal (ex: "69001")
 * @param {string} [options.naf]         Code NAF / APE (ex: "94.99Z", "74.20Z")
 * @param {number} [options.page]        Numéro de page (défaut: 1)
 * @param {number} [options.perPage]     Nombre de résultats par page (max 25)
 */
export async function searchProspectsApi({
  target,
  query = '',
  departement = '',
  codePostal = '',
  naf = '',
  page = 1,
  perPage = 20,
}) {
  const params = new URLSearchParams();

  // Mot-clé obligatoire ou filtre explicite requis par l'API
  if (query && query.trim()) {
    params.set('q', query.trim());
  }

  // Uniquement les structures actives
  params.set('etat_administratif', 'A');

  if (target === 'associations') {
    params.set('est_association', 'true');
  } else if (target === 'micro') {
    params.set('est_entrepreneur_individuel', 'true');
    // Nature juridique 1000 = Entrepreneur individuel (inclut les micro-entrepreneurs)
    params.set('nature_juridique', '1000');
  } else {
    throw new Error(`Cible inconnue "${target}". Utilisez "associations" ou "micro".`);
  }

  if (departement && departement.trim()) {
    params.set('departement', departement.trim());
  }
  if (codePostal && codePostal.trim()) {
    params.set('code_postal', codePostal.trim());
  }
  if (naf && naf.trim()) {
    params.set('activite_principale', naf.trim().toUpperCase());
  }

  params.set('page', String(Math.max(1, page)));
  params.set('per_page', String(Math.min(25, Math.max(1, perPage))));

  const url = `${API_BASE}?${params.toString()}`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);

  try {
    const res = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'TitoProspector/1.0 (+https://tito-gestion.com)',
      },
      signal: controller.signal,
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`API recherche-entreprises HTTP ${res.status}: ${body.slice(0, 200)}`);
    }

    const data = await res.json();
    const results = Array.isArray(data.results) ? data.results : [];

    // Politesse rate-limit API gouv (7 req/s max)
    await sleep(250);

    return {
      totalResults: data.total_results || results.length,
      totalPages: data.total_pages || 1,
      page: data.page || page,
      prospects: results.map((r) => normalizeEntity(r, target)),
    };
  } finally {
    clearTimeout(timeout);
  }
}

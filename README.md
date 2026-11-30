# Tito Prospector (`https://tito-gestion.com`)

Agent de prospection B2B & associatif en Node.js pour **Tito**, avec envoi **SMTP Hostinger en texte brut** depuis `tito@fabienmarceau.com`, sourcing via l'API publique `recherche-entreprises.api.gouv.fr`, lecture des sites publics, rédaction IA personnalisée et **validation humaine obligatoire avant chaque envoi** (plafond strict 15–20 mails/jour).

## Installation & Configuration

```bash
cd tito-prospector
npm install
cp .env.example .env
```

Renseigne dans `.env` :
1. **`SMTP_PASS`** : le mot de passe de ta boîte Hostinger `tito@fabienmarceau.com` (`smtp.hostinger.com`, port `465`, SSL).
2. **Une clé API IA** : `GEMINI_API_KEY` (recommandé, par défaut `gemini-2.5-flash`), ou `OPENAI_API_KEY`, ou `ANTHROPIC_API_KEY`.
3. *(Optionnel mais recommandé)* **`BRAVE_SEARCH_API_KEY`** ou **`SERPER_API_KEY`** pour trouver les sites publics de manière plus fiable que le fallback DuckDuckGo.

Vérifie ta connexion SMTP Hostinger avant le premier envoi :

```bash
npm run test-smtp
```

## Utilisation

### 1. Mode complet (recherche → lecture des sites → rédaction IA → validation → envoi)

**Cible Associations loi 1901 (trésoriers bénévoles) :**
```bash
npm start -- --target=associations --query="association culturelle" --dept=69 --limit=8
```

**Cible Micro-entrepreneurs / indépendants :**
```bash
npm start -- --target=micro --query="photographe" --dept=69 --limit=8
```

**Tester sans envoyer de vrai mail (`--dry-run`) :**
```bash
npm start -- --target=associations --query="théâtre" --dept=69 --limit=5 --dry-run
```

### 2. Mode en 2 étapes (préparer puis valider plus tard)

```bash
npm run find -- --target=micro --query="graphiste" --dept=33 --limit=10
npm run review
```

### 3. Suivi & Exclusions

```bash
npm run stats
node src/index.js optout contact@exemple.fr
```

## Garde-fous intégrés

- **Validation humaine systématique** : aucun email n'est envoyé sans que tu tapes `[e]` après relecture de l'objet et du corps.
- **Texte brut pur (`text/plain`)** : zéro HTML, zéro pixel de tracking, zéro Markdown.
- **Plafond quotidien strict** : configurable via `MAX_DAILY_EMAILS` (15 par défaut, bloqué en dur à **20/jour max**) + délai anti-spam entre deux envois (`MIN_DELAY_BETWEEN_EMAILS_SEC=45`).
- **Déduplication & opt-out** : les prospects déjà contactés ou exclus sont enregistrés dans `data/` (ignoré par Git) et ne sont jamais recontactés.

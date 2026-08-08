# CMStatic — Design

Date : 2026-08-08

## Contexte

Outil réutilisable pour tous les projets clients d'une activité freelance de sites vitrines statiques (HTML/CSS/JS sans framework). Deux interfaces web séparées, aucune ligne de commande au quotidien :

1. **Dashboard admin** (`/admin`) — usage exclusif du freelance, gère tous les projets clients.
2. **Éditeur client** (`/edit/<slug>`) — un par projet, permet au client de modifier lui-même texte et images, potentiellement en plusieurs langues.

Chaque site client est hébergé sur Netlify (un compte unique, un site Netlify par client). Le bouton "Publier" de l'éditeur déploie automatiquement sur Netlify. L'app elle-même (dashboard + éditeur) tourne en Docker sur un VPS.

## Convention de marquage

Un site statique devient éditable en ajoutant deux attributs dans son HTML, une fois par projet :
- `data-edit="cle.unique"` sur un élément texte
- `data-edit-img="cle.unique"` sur une `<img>` ou un élément à background-image

Le marquage reste identique quel que soit le nombre de langues — seule la valeur stockée derrière chaque clé devient multi-langue.

## Support multilingue

- Chaque projet définit dans `config.json` la liste des langues supportées et une langue par défaut.
- `content.json` stocke chaque clé comme un objet par langue : `{ "hero.title": { "en": "Welcome", "km": "..." } }`.
- La génération statique produit un dossier de sortie par langue (`dist/en/`, `dist/km/`...), la langue par défaut étant aussi servie à la racine `dist/`. Un switcher de langue (liens statiques) est injecté automatiquement dès que plusieurs langues sont configurées.
- Si une traduction manque pour une langue : dans l'éditeur, la clé est visuellement marquée "manquante" (bordure/icône) ; dans le HTML généré, on retombe sur la valeur de la langue par défaut plutôt que de publier un champ vide.
- Les images sont partagées entre langues par défaut (`{"shared": "chemin"}`). Le client peut, image par image, cliquer un bouton "image différente par langue" pour la détacher (`{"fr": "...", "en": "..."}`).
- Le bouton "Publier" déploie toutes les langues configurées en une seule opération.

## Stack & choix de libs

| Domaine | Choix | Justification |
|---|---|---|
| Langage backend | TypeScript | Sécurité de types sur les structures multi-langue réutilisées sur des dizaines de projets pendant des années |
| Serveur | Express | Minimal, éprouvé |
| Frontend admin/éditeur | HTML statique + JS vanilla + Alpine.js, consommant une API JSON | Pas de build step, séparation nette backend/front |
| Manipulation HTML | Cheerio | API jQuery-like, léger, suffisant pour lire/écrire attributs et texte (pas besoin d'exécuter JS/CSS comme jsdom) |
| Auth admin | Mot de passe unique hashé (bcrypt) en variable d'env, session JWT signé (cookie httpOnly) | Stateless, pas de DB nécessaire |
| Auth client | Lien magique (token aléatoire, TTL 15 min, usage unique) via Resend ; session JWT (cookie httpOnly, ~24h) scopée au slug du projet | Pas de DB pour un token à durée de vie courte |
| Rate limiting | express-rate-limit (store mémoire) | Suffisant en mono-instance |
| Upload/traitement images | multer + sharp (resize/compression auto, largeur max ~2000px) | Évite les photos client non optimisées qui plombent le site livré |
| Déploiement | API Netlify Deploys (zip direct) | Pas de Git requis |
| Stockage | Fichiers JSON par projet + registre global `projects.json` | Pas de DB nécessaire vu le volume |
| Tests | Vitest (unit) + Supertest (API) | Léger, bon support TS natif |

## Architecture générale

Un seul serveur Express sert les deux interfaces (`/admin/*` et `/edit/<slug>/*`), avec deux middlewares d'auth distincts et cloisonnés. Le middleware client vérifie systématiquement que le slug de l'URL correspond au projet autorisé par le token de session — aucun accès croisé entre projets clients.

```
Admin ──────▶ /admin (dashboard) ─┐
                                   │
Client ── magic link ─▶ /edit/<slug> ─▶ Serveur Express (TS)
                                   │      - API JSON commune
                                   │      - auth admin (JWT) / auth client (Resend)
                                   │      - générateur statique (Cheerio)
                                   │      - client Netlify Deploy
                                   ▼
                    projects/<slug>/ (volume Docker)  ── Netlify API ── Resend API
```

## Historique & rollback

- À chaque publication, avant d'écraser `content.json`, l'état courant est copié dans `projects/<slug>/history/<timestamp>.json` (toutes langues).
- Rotation FIFO : 5 versions maximum conservées.
- Rollback accessible **admin uniquement** : liste des 5 dernières versions (date), bouton "Restaurer" → remplace `content.json` par le snapshot choisi, régénère `dist/`, redéploie sur Netlify. Le rollback lui-même crée une nouvelle entrée d'historique.

## Arborescence complète

```
cmstatic/
├── docker-compose.yml
├── Dockerfile
├── .env.example
├── .dockerignore
├── .gitignore
├── package.json
├── tsconfig.json
├── vitest.config.ts
├── scripts/
│   └── backup-projects.sh          # tar + rsync/cron : backup du dossier projects/
├── docs/
│   └── superpowers/specs/
│       └── 2026-08-08-cmstatic-design.md
├── src/
│   ├── server.ts                    # entrypoint, bootstrap Express
│   ├── config/
│   │   ├── env.ts                   # charge & valide les vars d'env
│   │   └── constants.ts             # MAX_HISTORY=5, TTL lien magique, TTL session...
│   ├── middleware/
│   │   ├── adminAuth.ts
│   │   ├── clientAuth.ts
│   │   ├── rateLimit.ts
│   │   └── errorHandler.ts
│   ├── routes/
│   │   ├── admin/
│   │   │   ├── auth.routes.ts
│   │   │   ├── projects.routes.ts
│   │   │   ├── history.routes.ts
│   │   │   ├── export.routes.ts
│   │   │   └── index.ts
│   │   ├── editor/
│   │   │   ├── auth.routes.ts
│   │   │   ├── content.routes.ts
│   │   │   ├── images.routes.ts
│   │   │   ├── publish.routes.ts
│   │   │   └── index.ts
│   │   └── pages.routes.ts
│   ├── services/
│   │   ├── projectStore.ts
│   │   ├── projectRegistry.ts
│   │   ├── scanner.ts
│   │   ├── siteGenerator.ts
│   │   ├── historyService.ts
│   │   ├── netlifyClient.ts
│   │   ├── resendClient.ts
│   │   ├── magicLinkStore.ts
│   │   ├── imageService.ts
│   │   └── zipService.ts
│   ├── types/
│   │   ├── project.ts
│   │   └── api.ts
│   └── utils/
│       ├── slugify.ts
│       ├── jwt.ts
│       └── logger.ts
├── public/
│   ├── admin/
│   │   ├── index.html
│   │   ├── login.html
│   │   ├── project.html
│   │   ├── new-project.html
│   │   ├── css/admin.css
│   │   └── js/
│   │       ├── admin-api.js
│   │       ├── dashboard.js
│   │       ├── project-detail.js
│   │       └── new-project.js
│   └── editor/
│       ├── login.html
│       ├── verify.html
│       ├── index.html
│       ├── css/editor.css
│       └── js/
│           ├── editor-api.js
│           ├── editor.js
│           └── inject/editable.js
├── projects/                        # VOLUME DOCKER PERSISTANT
│   └── <slug>/
│       ├── config.json
│       ├── content.json
│       ├── history/
│       │   └── <timestamp>.json     # 5 max, rotation FIFO
│       ├── source/
│       ├── assets/
│       │   ├── shared/
│       │   └── <lang>/
│       └── dist/                    # dernier état PUBLIÉ (Netlify) ; jamais modifié pendant l'édition du brouillon
│           └── <lang>/
├── projects.json                    # registre global
└── tests/
    ├── unit/
    │   ├── siteGenerator.test.ts
    │   ├── scanner.test.ts
    │   └── historyService.test.ts
    └── api/
        ├── admin.test.ts
        └── editor.test.ts
```

## Modèle de données

**`projects/<slug>/config.json`**
```json
{
  "name": "Restaurant Le Basilic",
  "slug": "le-basilic",
  "createdAt": "2026-06-01T10:00:00.000Z",
  "languages": ["fr", "en"],
  "defaultLanguage": "fr",
  "authorizedEmails": ["client@lebasilic.fr"],
  "netlify": {
    "siteId": "abcd1234-...",
    "siteName": "le-basilic-cmstatic",
    "url": "https://le-basilic-cmstatic.netlify.app"
  },
  "lastPublishedAt": "2026-08-01T09:30:00.000Z"
}
```

**`projects/<slug>/content.json`**
```json
{
  "hero.title": { "fr": "Bienvenue", "en": "Welcome" },
  "hero.subtitle": { "fr": "Cuisine méditerranéenne", "en": "" },
  "about.image": { "shared": "assets/shared/about.jpg" },
  "hero.image": { "fr": "assets/fr/hero.jpg", "en": "assets/en/hero.jpg" }
}
```
- Clé texte → objet `{lang: string}`.
- Clé image → `{"shared": "chemin"}` par défaut, ou une entrée par langue si détachée.
- `scanner.ts` initialise toujours les clés image en `shared`.

**`projects/<slug>/history/<timestamp>.json`** — snapshot complet de `content.json` au moment de la publication (même format).

**`projects.json`** (racine, registre global)
```json
{
  "projects": [
    { "slug": "le-basilic", "name": "Restaurant Le Basilic", "languages": ["fr","en"], "createdAt": "...", "lastPublishedAt": "...", "liveUrl": "https://..." }
  ]
}
```
Résumé dénormalisé pour lister vite le dashboard. `config.json` de chaque projet reste la source de vérité ; `projects.json` est resynchronisé à chaque écriture de `config.json`.

## Flux principaux

**Création de projet (admin)**
1. Upload zip du site → extraction dans `projects/<slug>/source/`.
2. `scanner.ts` (Cheerio) liste tous les `[data-edit]`/`[data-edit-img]` → propose un `content.json` initial (langue par défaut pré-remplie avec le texte actuel du HTML, autres langues vides) → affiché à l'admin pour vérification avant validation.
3. Admin configure langues + emails autorisés.
4. Validation : écriture `config.json`/`content.json`, `netlifyClient.createSite()`, mise à jour `projects.json`.

**Édition (client)**
1. Login par lien magique → session JWT (cookie httpOnly, 24h) scopée au slug.
2. Éditeur charge `content.json` de la langue active, injecte `editable.js` dans l'iframe. L'iframe pointe vers une preview générée à la volée (en mémoire, via `siteGenerator`) depuis `source/` + `content.json` courant — **`dist/` n'est jamais touché ici** et continue de représenter le dernier état réellement publié sur Netlify.
3. Chaque édition (texte ou image) → `PATCH /api/edit/:slug/content` → écrit directement dans `content.json` (draft). Sauvegarde continue, pas de bouton "sauvegarder" séparé.

**Publication**
1. Client clique "Publier".
2. `historyService` snapshote le `content.json` actuellement live dans `history/` (rotation à 5).
3. `siteGenerator` régénère `dist/<lang>/` pour toutes les langues depuis `source/` + `content.json`, retire `data-edit*` et les scripts éditeur, injecte le switcher de langue si >1 langue.
4. `zipService` zippe `dist/`, `netlifyClient.deploy()` envoie à l'API Netlify Deploys.
5. Statut renvoyé en temps réel ("Publication en cours..." → "Site à jour ✅" ou erreur claire) ; `config.json.lastPublishedAt` mis à jour.

**Rollback (admin)**
1. Admin choisit une entrée d'historique → `historyService.rollback()` sauvegarde l'état courant comme nouvelle entrée d'historique, remplace `content.json` par le snapshot choisi, relance génération + déploiement (mêmes étapes que Publication 3-5).

## Fonctionnalités admin (`/admin`)

- Protégé par login unique (mot de passe hashé, session JWT).
- Liste des projets (nom, langues, date de création, dernière publication, URL Netlify live).
- "Nouveau projet" : upload zip, scan `data-edit*`, vérification du `content.json` initial, config langues, emails autorisés, création automatique du site Netlify.
- Par projet : voir/modifier emails autorisés et langues, voir le contenu par langue (lecture), statut du dernier déploiement + URL live, lien direct `/edit/<slug>`, historique/rollback (5 versions), export zip autonome (toutes langues, attributs `data-edit*` retirés), suppression (avec confirmation).
- **Hors scope** : transfert natif du site Netlify vers un compte externe (pas d'API publique fiable pour ça) — remplacé par la fonctionnalité d'export zip existante, qui couvre le besoin de transfert de propriété autrement.

## Fonctionnalités éditeur client (`/edit/<slug>`)

- Auth par lien magique (Resend), rate limiting (3/15min par email), token 15 min usage unique.
- Sélecteur de langue (onglets) si plusieurs langues.
- Site chargé en iframe, édition au clic (`contenteditable` pour texte, bouton upload au survol pour image).
- Option "image différente par langue" par image.
- Sauvegarde continue du brouillon, publication explicite via bouton "Publier".
- Zéro jargon technique dans l'UI (pas de mention JSON/Netlify/build).

## Gestion des erreurs

- `errorHandler.ts` centralise : toute erreur devient `{ error: { code, message } }` avec statut HTTP adapté, jamais de crash silencieux ni de stack trace exposée.
- Erreurs Netlify (token invalide, quota, site introuvable) et Resend (clé invalide, échec d'envoi) catchées dans leurs clients respectifs, traduites en messages clairs — précis côté admin, zéro-jargon côté client.
- Toute tentative d'accès à un projet non autorisé par le token/session → 403 immédiat, avant toute lecture disque.

## Tests

- **Unitaires (Vitest)** : `siteGenerator` (injection multi-langue, fallback langue par défaut, retrait `data-edit*`), `scanner` (extraction des clés), `historyService` (rotation, rollback).
- **API (Supertest)** : routes admin et éditeur, `netlifyClient`/`resendClient` mockés (aucun appel réseau réel en test).
- **UI** : parcours complet testé manuellement dans le navigateur (créer projet, éditer, publier, vérifier le site live) une fois l'implémentation posée.

## Déploiement (Docker + VPS)

- App packagée en conteneur Docker, `docker-compose.yml` prêt pour un petit VPS (ex. Hetzner CX22).
- `projects/` monté en volume Docker persistant.
- Secrets (token Netlify, clé Resend, secret session, hash mdp admin) via `.env` non commité, chargé par `docker-compose.yml`.
- `restart: always`.
- `scripts/backup-projects.sh` : tar + rsync (ou cron) du dossier `projects/` vers un stockage externe — seule donnée critique et non reproductible de l'app.
- Pas de scaling horizontal, load balancing ni orchestration complexe — mono-instance, volume d'usage limité et prévisible.

## Contraintes

- Dépendances minimales, pas de framework front lourd.
- Sécurité stricte : cloisonnement total entre projets clients ; dashboard admin totalement inaccessible sans le login admin.
- Gestion propre des erreurs d'API Netlify/Resend, messages clairs, jamais de crash silencieux.

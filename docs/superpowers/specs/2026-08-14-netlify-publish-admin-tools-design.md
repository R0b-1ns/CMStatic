# Outils admin autour du déploiement Netlify — Design

Date : 2026-08-14

## Contexte

Suite au correctif de la collision de sous-domaine Netlify (422 `subdomain must be unique`) et de la vérification `index.html`, plusieurs lacunes connexes ont été identifiées dans le flux création → déploiement → édition :

1. `createProject` (`src/services/adminProjectService.ts`) crée le site Netlify (métadonnées seules) mais ne le déploie jamais — le site reste vide tant que personne ne clique "Publier" dans l'éditeur client.
2. Aucun indicateur de statut de déploiement n'existe côté admin.
3. Retenter une publication depuis l'admin nécessite de passer par le flux magic-link client.
4. Ouvrir l'éditeur d'un projet depuis l'admin (ex. pour reproduire un bug signalé par un client) nécessite aussi le flux magic-link.

Un projet local orphelin (`projects/.creating/le-basilic/`) a été trouvé pendant l'investigation : une création interrompue avant l'étape finale de renommage. Il confirme que `createProject` n'a aujourd'hui aucune tolérance de panne après la création du site Netlify — un point pris en compte dans le design ci-dessous (partie A).

Aucune remédiation n'est prévue pour un projet déjà cassé par l'absence historique d'`index.html` (ex. le projet "Robin Simonneau" en prod) — l'utilisateur le corrige manuellement côté VPS.

## Partie A — Déploiement automatique à la création

**But** : qu'un projet nouvellement créé soit immédiatement live sur Netlify, sans étape manuelle supplémentaire.

**Changement** — dans `createProject` (`adminProjectService.ts`), après `createSite(slug, netlifyApiToken)` et avant l'écriture de `config.json` :

1. `generateSite({ sourceDir: buildSourceDir, outDir: <buildDir>/dist, content, languages, defaultLanguage })` — pas d'`assetsDir` (aucune image client n'a encore été uploadée à ce stade).
2. `zipDirectory(distDir)`.
3. `deploySite(site.siteId, zipBuffer, netlifyApiToken)`.

Ces trois appels sont exactement ceux que `publishService.publishProject` utilise déjà — même logique, pas de nouvelle abstraction.

**Résultat** :
- Succès → `config.lastPublishedAt` est renseigné (au lieu de `null`).
- Échec (réseau, Netlify indisponible, etc.) → **non fatal**. On logue un `console.warn`, on laisse `lastPublishedAt: null`, et le reste de `createProject` continue normalement (écriture config/content, renommage `.creating/<slug>` → `projects/<slug>`, enregistrement registre). Le projet existe avec son site Netlify (vide), et devient rattrapable via le bouton "Publier" de la partie C.
- Seul un échec de `createSite` lui-même reste fatal (comportement actuel inchangé — sans site Netlify, pas de projet valide).

Cette règle "site créé mais pas encore déployé n'est jamais une erreur bloquante" évite de reproduire le cas orphelin `.creating/le-basilic/` trouvé pendant l'investigation.

## Partie B — Badge de statut de déploiement Netlify

**But** : un aperçu visuel de l'état du dernier déploiement directement sur la page projet de l'admin.

**Backend** : aucun changement — `config.netlify.siteId` et `config.netlify.siteName` sont déjà renvoyés par `GET /api/admin/projects/:slug`.

**Frontend** (`public/admin/project.html` + `project-detail.js`) : dans `loadProject()`, si `config.netlify` existe, injecter à côté du lien "View live site" :

```html
<a href="https://app.netlify.com/projects/{siteName}/deploys" target="_blank" rel="noopener">
  <img src="https://api.netlify.com/api/v1/badges/{siteId}/deploy-status" alt="Netlify deploy status" />
</a>
```

Emplacement unique choisi : page détail du projet (pas la liste du dashboard).

## Partie C — Bouton "Publier" dans l'admin

**But** : retenter une publication (notamment après un échec de la partie A) sans passer par le magic-link.

**Backend** : nouvelle route `POST /api/admin/projects/:slug/publish` dans `projects.routes.ts`, protégée par le même middleware `adminAuth` que le reste du routeur. Appelle `publishProject(slug, projectsRoot, netlifyApiToken)` (service déjà utilisé par la route client `/api/edit/:slug/publish`) et renvoie le `ProjectConfig` complet — contrairement à la route client, qui renvoie une réponse restreinte pour ne pas exposer `authorizedEmails`/l'id Netlify à un client, l'admin voit déjà tout via `GET /:slug` et `PATCH /:slug`.

**Frontend** : sur `project.html`, un bouton "Publier" avec statut inline (Publication en cours… / Site à jour ✅ / Échec, réessayer), repris du pattern déjà existant dans `editor.js` (`publishBtn`/`publishStatus`). Placé sous le lien "Client editor link", avant la carte Configuration. `admin-api.js` gagne `publishProject(slug)`. Au succès, `loadProject()` est rappelé pour rafraîchir "Last published" et le badge (partie B).

## Partie D — Bouton "Éditer" dans l'admin (sans magic-link)

**But** : ouvrir l'éditeur d'un projet directement depuis l'admin, par exemple pour reproduire un bug signalé par un client.

**Constat** : `/edit/:slug` est protégé par le cookie `cmstatic_client_session` (JWT `{slug, email, type:'client'}`, signé par `signSession`), posé uniquement par `GET /edit/:slug/verify` après un clic sur le lien magique (`pages.routes.ts`). Le champ `email` de ce JWT n'est relu nulle part ailleurs dans le code (aucune attribution des modifications, aucun usage dans l'historique) — il ne sert qu'à la vérification initiale du lien. Émettre ce même type de session depuis l'admin est donc sûr et cohérent avec l'architecture existante.

**Backend** : nouvelle route `GET /api/admin/projects/:slug/edit-session`, protégée par `adminAuth`. Vérifie que le projet existe, signe `signSession({ slug, email: 'admin' }, sessionSecret, SESSION_TTL_SECONDS, 'client')`, pose le cookie `cmstatic_client_session` (mêmes options que `pages.routes.ts` : `httpOnly`, `secure: secureCookies`, `sameSite: 'lax'`), puis redirige (302) vers `/edit/:slug` — miroir exact de `/edit/:slug/verify`.

`ProjectsRouterDeps` (et son instanciation dans `app.ts`) gagne `sessionSecret: string` et `secureCookies: boolean`, déjà disponibles dans `AppConfig` au moment où le routeur est construit.

**Frontend** : sur `project.html`, un nouveau bouton "Ouvrir l'éditeur" (`target="_blank"`, comme "View live site") pointant vers cette route. Distinct du lien "Client editor link" existant, qui reste inchangé (informatif — l'URL que les clients utilisent via leur propre lien magique).

**Sécurité** : aucune élévation de privilège réelle — l'admin a déjà un contrôle total sur le projet via les routes existantes (suppression, config, rollback, export, et maintenant publish). Ce bouton évite seulement un aller-retour email pour un accès déjà possédé par ailleurs.

## Tests

- `tests/unit/adminProjectService.test.ts` : `createProject` appelle `generateSite`/`zipDirectory`/`deploySite` avec les bons arguments et pose `lastPublishedAt` ; un échec de `deploySite` (ou `generateSite`) n'empêche pas la création du projet et laisse `lastPublishedAt: null`.
- `tests/unit/projects.routes.test.ts` : `POST /:slug/publish` appelle `publishProject` et renvoie le config complet ; `GET /:slug/edit-session` pose le cookie client et redirige vers `/edit/:slug` pour un projet existant, 404 pour un projet inexistant.
- Partie B (badge) : pas de logique testable côté backend (données déjà exposées) ; vérification manuelle en navigateur suffisante pour le rendu du badge/lien.

## Hors périmètre

- Remédiation automatique des projets déjà cassés (pas d'`index.html`) créés avant le correctif — traité manuellement par l'utilisateur.
- Tout mécanisme d'audit/logging des accès admin à l'éditeur (partie D) — l'admin a déjà une autorité complète sur les projets par ailleurs, YAGNI pour l'instant.

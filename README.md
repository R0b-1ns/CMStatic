# CMStatic

Backend + admin/editor UI for managing static client sites: an admin uploads a
site zip, CMStatic scans it for editable regions, and clients edit their own
content through a magic-link editor. Sites are published to Netlify.

This README is a deployment runbook and covers how to prepare a site for
CMStatic. Design and implementation plans live in `docs/superpowers/`.

## Making a site editable (`data-edit` markup)

Before uploading a site's zip through the admin dashboard, its HTML needs two
attributes added — once, by hand or with an AI's help (prompt below). This
markup is what the scanner reads to build the initial `content.json`, and
what the client editor uses to find editable regions. It stays identical no
matter how many languages the project ends up supporting.

- **`data-edit="key"`** — on any element whose visible text a client should
  be able to edit directly (a heading, a paragraph, a button label, a short
  blurb). The client editor makes the element `contenteditable` and saves its
  `textContent` — so mark only elements that hold plain text, not elements
  that also contain other tagged elements or interactive children (buttons,
  nested links). Marking a container like that flattens everything inside it
  to plain text on save, destroying whatever nested structure was there.
- **`data-edit-img="key"`** — on an `<img>` tag (its `src` becomes editable),
  or on an element with an **inline** `style="background-image: url(...)"`.
  A background image set from an external stylesheet can't be made editable
  this way — only inline styles are read.

```html
<!-- before -->
<h1>Bienvenue chez Le Basilic</h1>
<img src="hero.jpg" alt="Terrasse du restaurant">

<!-- after -->
<h1 data-edit="hero.title">Bienvenue chez Le Basilic</h1>
<img data-edit-img="hero.image" src="hero.jpg" alt="Terrasse du restaurant">
```

**Keys** are short, dot-separated, lowercase strings describing the element's
role and location (`hero.title`, `hero.subtitle`, `hero.image`, `about.text`,
`footer.copyright`). They must be **unique across the whole site**. If the
same element (a shared header or footer) repeats on multiple pages, reuse the
same key on every page so edits stay in sync everywhere it appears.

Don't mark `<script>`/`<style>`/`<meta>`/`<title>`, pure layout wrappers with
no text of their own, or purely decorative images. For a `<nav>` with several
links, mark each link's own text individually with a distinct key rather than
tagging the whole nav block as one editable blob.

### Automating it with an AI

The tagging is mechanical enough to hand to an AI. Paste the prompt below
into Claude/ChatGPT/Cursor/etc. along with the HTML file(s):

```text
You are preparing a static HTML website to be editable through CMStatic, a
CMS that lets non-technical clients edit their own site's text and images.

Your task: add `data-edit` and `data-edit-img` attributes to the HTML I
provide, following these exact rules. Do not change anything else — no
restructuring, no rewriting of text, no touching CSS/JS files, no
reformatting of unrelated markup.

RULES:

1. Text elements: add `data-edit="<key>"` to any element whose visible text
   a non-technical client should be able to edit directly (headings,
   paragraphs, button labels, link text, short blurbs). Use the element's
   own existing text — do not translate or rewrite it.

2. Image elements: add `data-edit-img="<key>"` to:
   - any `<img>` tag whose image a client should be able to replace, OR
   - any element with an INLINE `style="background-image: url(...)"` (not a
     class-based background from an external stylesheet — if the image comes
     from an external CSS file, leave it alone, it cannot be made editable
     this way).

3. Key naming: short, dot-separated, lowercase keys describing the element's
   role and location on the page, e.g. `hero.title`, `hero.subtitle`,
   `hero.image`, `about.text`, `contact.email`, `footer.copyright`. Every key
   must be UNIQUE across the entire site (all pages combined) — if the same
   element (e.g. a shared header or footer) appears on multiple pages, reuse
   the SAME key on every page so it stays in sync everywhere it appears.

4. What NOT to mark:
   - Do not add `data-edit` to an element that contains OTHER tagged
     elements or interactive children (buttons, forms, nested links) —
     mark the innermost text-only element instead. Marking a container that
     mixes plain text with child elements flattens everything to plain text
     when a client edits it, destroying the nested structure.
   - Do not mark `<script>`, `<style>`, `<meta>`, `<title>`, or purely
     structural/layout wrapper elements with no direct text of their own.
   - Do not mark purely decorative images (icons, dividers) unless they are
     genuinely content a client would want to swap (a logo, a hero photo, a
     team photo) — use judgment.
   - For a `<nav>`, don't tag the whole block as one — if each link's label
     should be independently editable, mark each link's text individually
     with its own distinct key.

5. Do not change any attribute other than adding `data-edit`/`data-edit-img`.
   Do not change tag structure, class names, ids, or any existing attribute.

OUTPUT: return the complete modified HTML file(s), unchanged except for the
added attributes. If multiple files are provided, process each one and label
which output belongs to which file. At the end, list every key you
introduced with a one-line description of what it controls, so I can check
for accidental duplicates.

Here is the HTML to process:
[paste your HTML here]
```

Always skim the AI's key list afterward for accidental duplicates or an
over-eager tag placed on a container it shouldn't have touched — the rules
above cover the common mistakes, but the AI can still misjudge an edge case.

## Deployment (VPS, Docker Compose)

The stack is two containers: `app` (Node 20, the CMStatic server) and `caddy`
(reverse proxy, automatic HTTPS via Let's Encrypt). Client data lives in the
host directory `./projects`, bind-mounted into the app container.

### Prerequisites

- A Linux VPS with Docker Engine and the Compose plugin.
- A domain whose DNS A/AAAA record already points at the VPS. Caddy obtains the
  certificate on first boot, and that only works once DNS resolves.
- Ports 80 and 443 open and free on the host.

### 1. Configure the environment

```bash
git clone <this-repo> cmstatic && cd cmstatic
cp .env.example .env
```

Fill in every value in `.env`:

| Variable | Notes |
| --- | --- |
| `SESSION_SECRET` | Long random string, e.g. `openssl rand -hex 32`. |
| `ADMIN_PASSWORD_HASH` | bcrypt hash, see step 2. |
| `NETLIFY_API_TOKEN` | Personal access token used to create and deploy sites. |
| `RESEND_API_KEY` / `RESEND_FROM_EMAIL` | Used to send client magic-link emails. |
| `PORT` | Leave at `3000`; Caddy proxies to it inside the Compose network. |
| `PUBLIC_BASE_URL` | **See the warning below.** |
| `SECURE_COOKIES` | Set to `true` in production (Caddy terminates HTTPS). |
| `DOMAIN` | Your real domain, e.g. `edit.example.com`. Caddy reads it. |

`.env` is gitignored and must never be committed.

> **`PUBLIC_BASE_URL` must be set in lockstep with `DOMAIN`.**
> If you set `DOMAIN=edit.example.com`, you must also set
> `PUBLIC_BASE_URL=https://edit.example.com` in the same `.env`.
> `DOMAIN` only tells Caddy which certificate to obtain; `PUBLIC_BASE_URL` is
> the origin baked into the magic-link emails sent to clients. Leaving it at
> the default `http://localhost:3000` produces emails whose links are broken
> for every recipient, with no error anywhere in the logs.

### 2. Generate the admin password hash

```bash
node -e "require('bcrypt').hash('yourpassword', 12).then(console.log)"
```

Paste the output into `ADMIN_PASSWORD_HASH` **exactly as printed**, unescaped
(e.g. `$2b$12$abc...`). No `$$` escaping is needed: `docker-compose.yml` reads
`.env` with `format: raw`, which disables Compose's `${VAR}` interpolation of
the file's contents. The same applies to any other secret containing a `$`.

### 3. Make `./projects` writable by the container

The app container runs as the non-root `node` user (uid 1000). On a Linux VPS,
a bind-mounted host directory keeps its host ownership, so it must be owned by
uid 1000 or the app cannot write client data:

```bash
mkdir -p projects
sudo chown -R 1000:1000 projects
```

Do this **before** the first `docker compose up`. (This step is not needed on
macOS, where Docker Desktop's bind-mount layer remaps ownership automatically —
which is exactly why it is easy to miss when testing locally.)

### 4. Bring the stack up

```bash
docker compose up -d --build
```

Check `docker compose logs -f caddy` on first boot to confirm the certificate
was issued. The admin UI is then at `https://<your-domain>/admin/login.html`
(the dashboard itself is `/admin/`).

To deploy an update: `git pull && docker compose up -d --build`.

### 5. Schedule backups

`scripts/backup-projects.sh` writes a timestamped `tar.gz` of the `projects`
directory and, if `BACKUP_REMOTE` is set, rsyncs it to a remote destination.

In production, point `BACKUP_DIR` **outside the repository**. Its default is
`<repo>/backups`, which keeps growing inside the git tree and the Docker build
context. (`backups/` is gitignored and dockerignored as a safety net, but an
external directory is the right answer.)

Example daily cron entry (`crontab -e`):

```cron
0 3 * * * BACKUP_DIR=/var/backups/cmstatic BACKUP_REMOTE=user@backup-host:/srv/cmstatic/ /srv/cmstatic/scripts/backup-projects.sh >> /var/log/cmstatic-backup.log 2>&1
```

Drop `BACKUP_REMOTE` to keep backups local only. The script prunes nothing —
add your own retention policy (e.g. a `find -mtime +30 -delete`) if the backup
volume matters.

### 6. Set up automatic deploys (CI/CD)

`.github/workflows/deploy.yml` redeploys the stack automatically on every
push to `main`, via a self-hosted GitHub Actions runner installed on the
server itself — no inbound port needs to be open, since the runner polls
GitHub over an outbound connection only.

1. Go to the repo's **Settings → Actions → Runners → New self-hosted
   runner**, pick the OS/architecture matching your server (e.g. Linux ARM64
   for a Raspberry Pi), and follow the commands generated there — they
   include a short-lived registration token, so copy them fresh each time
   rather than reusing an old one.
2. Install it as a persistent service so it survives reboots. The default
   quick-start only shows the foreground `./run.sh`, which dies when the
   terminal closes — this step is easy to miss:
   ```bash
   sudo ./svc.sh install
   sudo ./svc.sh start
   ```
3. Confirm the runner shows as **Idle** on the repo's Runners page.

The workflow assumes the repo is deployed at `/opt/cmstatic` — update the
`cd` path in `deploy.yml` if yours differs. On every push to `main` it runs:
```bash
git fetch origin main
git reset --hard origin/main
docker compose up -d --build
docker image prune -f
```

`git reset --hard` (not `git pull`) avoids merge conflicts with any local
changes made directly on the server; `docker image prune -f` clears old
image layers after each rebuild so storage (e.g. an SD card) doesn't fill up
over time.

You can also trigger a deploy manually without pushing, from the repo's
**Actions** tab → **Deploy to Raspberry Pi** → **Run workflow** (the
`workflow_dispatch` trigger in the workflow file enables this).

**Security note:** a self-hosted runner executes whatever a workflow file in
the repo tells it to. Fine for a solo/private repo — avoid merging pull
requests from anyone you don't trust without reviewing them first, since a
malicious workflow change could run arbitrary code on the server.

## Local development

```bash
npm ci
cp .env.example .env    # SECURE_COOKIES=false, PUBLIC_BASE_URL=http://localhost:3000
npm run dev
```

```bash
npm test          # vitest
npm run typecheck # tsc --noEmit
```

## Known limitations

- **`POST /api/admin/login` has no rate limiting.** The client magic-link
  endpoint is rate-limited per project+email, but the admin login is not, so it
  is open to online password guessing now that the app is reachable on the
  public internet. Mitigate with a strong admin password and, if desired, a
  rate-limiting layer in the `Caddyfile`. This is pre-existing application
  behaviour, not something the Docker deployment introduces.
- Container images are tagged by major version (`node:20-slim`, `caddy:2-alpine`)
  rather than pinned by digest, so a rebuild can pick up upstream patch updates.

## Troubleshooting

- **Compose prints `The "<garbage>" variable is not set` on `up`.** Harmless.
  Compose also reads `./.env` as its own project-level variable file for
  interpolating `docker-compose.yml` itself, and stumbles over the `$` in your
  bcrypt hash there. The value delivered to the container is unaffected —
  `env_file: format: raw` handles that path. Do **not** "fix" it by escaping
  `$$` in `.env`; that would corrupt the hash for local `npm run dev`. Confirm
  with `docker compose exec app printenv ADMIN_PASSWORD_HASH`.
- **Clients receive magic links pointing at `localhost`.** `PUBLIC_BASE_URL` is
  wrong — see step 1.
- **Caddy never gets a certificate.** DNS is not yet pointing at the VPS, or
  port 80/443 is blocked or already bound by another service on the host.

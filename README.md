# CMStatic

Backend + admin/editor UI for managing static client sites: an admin uploads a
site zip, CMStatic scans it for editable regions, and clients edit their own
content through a magic-link editor. Sites are published to Netlify.

This README is a deployment runbook. Design and implementation plans live in
`docs/superpowers/`.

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

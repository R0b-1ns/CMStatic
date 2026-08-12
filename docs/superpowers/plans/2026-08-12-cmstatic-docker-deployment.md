# CMStatic — Plan 5/6 : Déploiement Docker + VPS

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Package CMStatic as a Docker Compose stack (app + Caddy reverse proxy for automatic HTTPS) that runs on a small VPS with `projects/` as the only durable, backed-up volume, closing the `secureCookies` TODO left open since Plan 4a.

**Architecture:** Two containers behind one `docker-compose.yml`: `app` (this Node/TypeScript codebase, run the same way it already runs today — `tsx src/server.ts`, no build step, no bundler) and `caddy` (official `caddy:2-alpine` image acting as a reverse proxy). Caddy terminates TLS — automatically, via Let's Encrypt for a real domain, or via its own internal CA for local testing against `localhost` — and forwards plain HTTP to `app` over the Docker-internal network; the app itself never needs to see TLS directly, it only needs to know cookies should carry the `Secure` flag once Caddy is in front of it. This is the user-approved choice for this plan (a plain "app behind an existing proxy" or "no HTTPS" design was considered and explicitly rejected in favor of a self-contained, zero-manual-cert-management stack, matching the project's "minimal ops" philosophy).

**Tech Stack:** Docker, Docker Compose (v2 `docker compose` syntax — already available in this environment, confirmed), Caddy 2 (automatic HTTPS), plain `bash` for the backup script (no new Node dependencies).

## Global Constraints

- **`projects/` is the ONLY durable Docker volume**, per the design spec ("projects/ monté en volume Docker persistant... seule donnée critique et non reproductible de l'app"). This plan relocates `projects.json` (currently a sibling file at the app root) to live INSIDE `projects/` specifically so a single directory bind-mount covers both — bind-mounting a single file that doesn't yet exist on the host is a well-known Docker footgun (Docker silently creates a directory in its place instead of the expected file), and `projects.json` doesn't exist until the first project is created, so this footgun is a real, first-run risk, not a hypothetical one. `registryPath` is already passed as an opaque parameter everywhere except its one hardcoded default in `src/server.ts` (confirmed via a full-codebase grep before writing this plan) — this is a narrowly-scoped, low-risk relocation, not a wider refactor.
- **`SECURE_COOKIES` is optional, not required**, defaulting to `false` for local/dev convenience (`npm run dev` over plain `http://localhost` must keep working unchanged) — the Docker Compose stack's own `.env` sets it to `true` explicitly, since that's the only context where Caddy is guaranteed to be in front terminating real TLS.
- **The app container runs as the non-root `node` user** (already present in the `node:20-slim` base image), consistent with the design spec's "Sécurité stricte" constraint. This means the host's `./projects` directory must be writable by that container user (UID 1000) — documented as a one-time `chown` step, not automated by this plan (a fresh VPS's exact UID mapping is the operator's to confirm, not something this plan should silently assume).
- **No build step, matching every other part of this codebase**: the Docker image runs `npm start` (`tsx src/server.ts`), exactly the same command already used outside Docker. `tsx` and `typescript` are already regular `dependencies` (not `devDependencies`), confirmed in `package.json` before writing this plan — `npm ci --omit=dev` inside the image works without any extra step.
- **No horizontal scaling, load balancing, or orchestration**, per the design spec ("Pas de scaling horizontal, load balancing ni orchestration complexe — mono-instance, volume d'usage limité et prévisible"). One `app` replica, one `caddy` replica, `restart: always` on both.
- **Local verification must never touch unrelated Docker resources.** This machine already has other, unrelated containers bound to host ports 80/3000/5432/8000/5001/11434 (confirmed via `docker ps` before writing this plan) — local testing of this plan's Caddy service (which wants host ports 80/443 for a real deployment) MUST use a temporary, uncommitted `docker-compose.override.yml` remapping to alternate host ports (e.g. `8080`/`8443`) for verification only. The committed `docker-compose.yml` keeps the real `80`/`443` mapping needed for an actual VPS. Never stop, remove, or otherwise touch any container this plan didn't create.
- **The backup script only ever reads `projects/` and writes to its own backup output location** — it must never modify anything under `projects/`.

---

### Task 1: `SECURE_COOKIES` environment variable

**Files:**
- Modify: `src/config/env.ts`
- Modify: `src/server.ts`
- Test: `tests/unit/env.test.ts`

**Interfaces:**
- Produces: `AppEnv.secureCookies: boolean` (new field) — consumed by `src/server.ts`'s `createApp({...})` call, replacing the hardcoded `secureCookies: false` placeholder and its `TODO` comment left by Plan 4a.

- [ ] **Step 1: Write the failing test**

Read the current `tests/unit/env.test.ts` first to confirm it still matches — it should have a `validEnv` fixture and 6 `it(...)` cases (full parse, PORT default, missing-vars error, PUBLIC_BASE_URL-specific error, trailing-slash normalization, invalid PORT). Add three new test cases inside the existing `describe('loadEnv', ...)` block, after the trailing-slash test and before the invalid-PORT test:

```typescript
  it('defaults secureCookies to false when SECURE_COOKIES is not set', () => {
    expect(loadEnv(validEnv).secureCookies).toBe(false);
  });

  it('sets secureCookies to true only for the exact string "true"', () => {
    expect(loadEnv({ ...validEnv, SECURE_COOKIES: 'true' }).secureCookies).toBe(true);
    expect(loadEnv({ ...validEnv, SECURE_COOKIES: 'TRUE' }).secureCookies).toBe(false);
    expect(loadEnv({ ...validEnv, SECURE_COOKIES: '1' }).secureCookies).toBe(false);
    expect(loadEnv({ ...validEnv, SECURE_COOKIES: 'yes' }).secureCookies).toBe(false);
  });

  it('does not require SECURE_COOKIES to be present at all', () => {
    expect(() => loadEnv(validEnv)).not.toThrow();
  });
```

Also update the existing first test (`'returns a fully parsed config when every required var is present'`) — its `toEqual({...})` object needs a `secureCookies: false` field added (since `validEnv` never sets `SECURE_COOKIES`, the parsed result must include the new field to keep matching exactly):

```typescript
  it('returns a fully parsed config when every required var is present', () => {
    expect(loadEnv(validEnv)).toEqual({
      sessionSecret: 'secret',
      adminPasswordHash: '$2b$12$hash',
      netlifyApiToken: 'nf-token',
      resendApiKey: 'rs-key',
      resendFromEmail: 'no-reply@example.com',
      publicBaseUrl: 'http://localhost:3000',
      secureCookies: false,
      port: 4000,
    });
  });
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node_modules/.bin/vitest run tests/unit/env.test.ts`
Expected: FAIL — the full-parse test's `toEqual` mismatches (missing `secureCookies` key in the actual result), and the three new tests fail since `loadEnv` doesn't return `secureCookies` at all yet.

- [ ] **Step 3: Update the implementation**

Read the current `src/config/env.ts` first to confirm it still matches (shown in full in this plan's Global Constraints discussion — it currently has `AppEnv` with 7 fields ending in `port: number`, a `REQUIRED_VARS` array of 6 entries, and `loadEnv` returning those 6 fields plus `port`). Replace its content with:

```typescript
export interface AppEnv {
  sessionSecret: string;
  adminPasswordHash: string;
  netlifyApiToken: string;
  resendApiKey: string;
  resendFromEmail: string;
  publicBaseUrl: string;
  secureCookies: boolean;
  port: number;
}

const REQUIRED_VARS = [
  'SESSION_SECRET',
  'ADMIN_PASSWORD_HASH',
  'NETLIFY_API_TOKEN',
  'RESEND_API_KEY',
  'RESEND_FROM_EMAIL',
  'PUBLIC_BASE_URL',
] as const;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): AppEnv {
  const missing = REQUIRED_VARS.filter((key) => !source[key]);
  if (missing.length > 0) {
    throw new Error(`Variables d'environnement manquantes : ${missing.join(', ')}`);
  }

  const port = source.PORT ? Number(source.PORT) : 3000;
  if (Number.isNaN(port)) {
    throw new Error(`PORT invalide : ${source.PORT}`);
  }

  return {
    sessionSecret: source.SESSION_SECRET!,
    adminPasswordHash: source.ADMIN_PASSWORD_HASH!,
    netlifyApiToken: source.NETLIFY_API_TOKEN!,
    resendApiKey: source.RESEND_API_KEY!,
    resendFromEmail: source.RESEND_FROM_EMAIL!,
    // Trailing slash stripped so magic-link URLs built as `${publicBaseUrl}/edit/...`
    // never come out with a double slash.
    publicBaseUrl: source.PUBLIC_BASE_URL!.replace(/\/$/, ''),
    // Not in REQUIRED_VARS: optional, defaults to false for local/dev convenience
    // (npm run dev over plain http://localhost). The Docker Compose stack's own
    // .env sets this to 'true' explicitly, since that's the only context where a
    // reverse proxy is guaranteed to be terminating real HTTPS in front of the app.
    secureCookies: source.SECURE_COOKIES === 'true',
    port,
  };
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node_modules/.bin/vitest run tests/unit/env.test.ts`
Expected: PASS (9 tests).

- [ ] **Step 5: Wire it into `server.ts`**

Read the current `src/server.ts` first to confirm it still matches (it currently has `secureCookies: false,` preceded by a comment `// TODO: flip based on real HTTPS termination once Plan 5 (Docker/deployment) decides it`). Replace that one line and its preceding comment:

```typescript
  secureCookies: env.secureCookies,
```

(No comment needed here anymore — the decision is made and documented in `env.ts` itself.)

- [ ] **Step 6: Run the full suite**

Run: `node_modules/.bin/vitest run && node_modules/.bin/tsc --noEmit`
Expected: all tests pass, typecheck clean.

- [ ] **Step 7: Commit**

```bash
git add src/config/env.ts src/server.ts tests/unit/env.test.ts
git commit -m "feat: add SECURE_COOKIES environment variable, closing the Plan 4a TODO"
```

---

### Task 2: Relocate `projects.json` into `projects/` for clean volume mounting

**Files:**
- Modify: `src/server.ts`
- Modify: `.gitignore`

**Interfaces:** none new — `registryPath` is already an opaque `string` parameter consumed by `projectRegistry.ts`/`adminProjectService.ts`/`projects.routes.ts`, none of which assume anything about its location. Only `server.ts`'s one hardcoded default changes.

This task has no automated test — `server.ts`'s bootstrap wiring has never had one (consistent with every prior plan's treatment of this file); verification is a manual smoke check plus the Task 6 full-stack verification later in this plan, which exercises the relocated path for real.

- [ ] **Step 1: Update `src/server.ts`**

Read the current file first to confirm it still matches. Change this one line:

```typescript
  registryPath: path.join(process.cwd(), 'projects.json'),
```

to:

```typescript
  registryPath: path.join(process.cwd(), 'projects', 'projects.json'),
```

- [ ] **Step 2: Update `.gitignore`**

Read the current `.gitignore` first to confirm it still matches (it has `node_modules/`, `projects/*`, `!projects/.gitkeep`, `/projects.json`, `/.staging/`, `.env`, `*.log`). Remove the now-stale `/projects.json` line — the new location (`projects/projects.json`) is already covered by the existing `projects/*` pattern, so this line no longer points anywhere meaningful:

```
node_modules/
projects/*
!projects/.gitkeep
/.staging/
.env
*.log
```

- [ ] **Step 3: Manual smoke check**

```bash
rm -rf /tmp/cmstatic-task2-check && mkdir -p /tmp/cmstatic-task2-check
cd /tmp/cmstatic-task2-check
node -e "
const path = require('path');
console.log(path.join(process.cwd(), 'projects', 'projects.json'));
"
cd -
```

Expected output: `/tmp/cmstatic-task2-check/projects/projects.json` — confirms the path-joining logic itself is correct (the real end-to-end proof comes from Task 6, once the whole app runs and actually writes a project through this path inside a container).

- [ ] **Step 4: Run the full suite** (confirms nothing else silently depended on the old path)

Run: `node_modules/.bin/vitest run && node_modules/.bin/tsc --noEmit`
Expected: all tests pass unchanged — no test in this codebase hardcodes `registryPath`'s location; they all pass their own temp-directory path explicitly (confirmed by the pre-plan grep).

- [ ] **Step 5: Commit**

```bash
git add src/server.ts .gitignore
git commit -m "feat: relocate projects.json inside projects/ so a single volume mount covers both"
```

---

### Task 3: Dockerfile and `.dockerignore`

**Files:**
- Create: `Dockerfile`
- Create: `.dockerignore`

**Interfaces:**
- Produces: a buildable image (no name convention required yet — Task 4's `docker-compose.yml` will reference `build: .`) that runs `npm start` and listens on port 3000 inside the container, expecting the same env vars `loadEnv` already requires.

- [ ] **Step 1: Write `.dockerignore`**

```
node_modules
.git
.gitignore
docs
tests
.claude
.superpowers
*.md
.env
.env.example
projects
projects.json
*.log
.DS_Store
docker-compose.override.yml
```

- [ ] **Step 2: Write `Dockerfile`**

```dockerfile
FROM node:20-slim

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY . .

ENV NODE_ENV=production
EXPOSE 3000

USER node

CMD ["npm", "start"]
```

- [ ] **Step 3: Build the image**

```bash
docker build -t cmstatic-test .
```

Expected: build succeeds (no errors). `sharp`'s native bindings install automatically for the image's platform via its own `optionalDependencies` mechanism — no extra `apt-get` packages are needed on `node:20-slim` for a modern `sharp` version (confirmed as `^0.33.4` in `package.json` before writing this plan).

- [ ] **Step 4: Smoke-test the built image standalone (no Compose yet)**

```bash
node -e "require('bcrypt').hash('smoke-test-password', 12).then(h => console.log(h))"
```

```bash
docker run --rm -d --name cmstatic-smoke \
  -p 3999:3000 \
  -e SESSION_SECRET=smoke-test-secret \
  -e ADMIN_PASSWORD_HASH='<paste the hash printed above>' \
  -e NETLIFY_API_TOKEN=unused-for-this-smoke-test \
  -e RESEND_API_KEY=unused-for-this-smoke-test \
  -e RESEND_FROM_EMAIL=no-reply@example.com \
  -e PUBLIC_BASE_URL=http://localhost:3999 \
  -e PORT=3000 \
  cmstatic-test

sleep 2
curl -s -o /dev/null -w "%{http_code}\n" http://localhost:3999/admin/index.html
# Expected: 200

docker logs cmstatic-smoke
# Expected: "CMStatic backend listening on port 3000", no errors

docker stop cmstatic-smoke
```

The container has no `projects/` volume mounted in this standalone check (that's what `docker-compose.yml` provides in Task 4) — writes would go to the container's own ephemeral filesystem, which is fine for this task's narrow purpose: proving the image builds and the server actually starts and serves requests.

- [ ] **Step 5: Clean up**

```bash
docker rmi cmstatic-test
```

- [ ] **Step 6: Commit**

```bash
git add Dockerfile .dockerignore
git commit -m "feat: add Dockerfile and .dockerignore for the app image"
```

---

### Task 4: `docker-compose.yml`, Caddyfile, and `.env.example` additions

**Files:**
- Create: `docker-compose.yml`
- Create: `Caddyfile`
- Modify: `.env.example`

**Interfaces:**
- Consumes: the `Dockerfile` from Task 3 (`build: .`).
- Produces: the full local stack (`app` + `caddy` services, `caddy_data`/`caddy_config` named volumes) — this is what an operator runs on a real VPS via `docker compose up -d`.

- [ ] **Step 1: Write `docker-compose.yml`**

```yaml
services:
  app:
    build: .
    restart: always
    env_file:
      - .env
    volumes:
      - ./projects:/app/projects
    expose:
      - "3000"

  caddy:
    image: caddy:2-alpine
    restart: always
    ports:
      - "80:80"
      - "443:443"
    env_file:
      - .env
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy_data:/data
      - caddy_config:/config
    depends_on:
      - app

volumes:
  caddy_data:
  caddy_config:
```

- [ ] **Step 2: Write `Caddyfile`**

```
{$DOMAIN:localhost} {
	reverse_proxy app:3000
}
```

`{$DOMAIN:localhost}` is Caddy's own environment-variable templating syntax: it reads `DOMAIN` from the container's environment (populated by `env_file: .env` on the `caddy` service, same as `app`) and falls back to the literal `localhost` if unset. For a real VPS with `DOMAIN=your-real-domain.com` in `.env` and DNS already pointing at the VPS, Caddy automatically obtains and renews a real Let's Encrypt certificate with zero further configuration. For local testing with `DOMAIN` unset (or explicitly `localhost`), Caddy automatically serves `https://localhost` using its own internally-trusted CA — no real ACME challenge is attempted for `localhost`.

- [ ] **Step 3: Update `.env.example`**

Read the current file first to confirm it still matches (four sections: Session/Auth, Netlify, Resend, Server — ending with `PUBLIC_BASE_URL=http://localhost:3000`). Add two new sections at the end:

```
# Cookies / TLS (used from Plan 5 onward) — set to "true" only once a reverse
# proxy (e.g. Caddy, see docker-compose.yml) is actually terminating HTTPS in
# front of the app. Leave "false" for local `npm run dev` over plain http://.
SECURE_COOKIES=false

# Docker / Caddy (used from Plan 5 onward) — your real domain in production,
# e.g. edit.example.com. DNS must already point at the VPS for Caddy to obtain
# a real certificate. Leave as "localhost" for local Docker Compose testing.
DOMAIN=localhost
```

- [ ] **Step 4: Local verification — bring up the stack without touching unrelated containers**

This machine already runs unrelated containers bound to host ports 80/3000/5432/8000/5001/11434 (confirmed via `docker ps` before this plan was written) — do not stop, remove, or otherwise touch any of them. Create a temporary, **uncommitted** override file (already excluded from the image by `.dockerignore`, and must also never be `git add`ed) remapping Caddy's host ports for this verification only:

```bash
cat > docker-compose.override.yml <<'EOF'
services:
  caddy:
    ports:
      - "8080:80"
      - "8443:443"
EOF
```

Prepare a real `.env` (do not commit it):

```bash
node -e "require('bcrypt').hash('smoke-test-password', 12).then(h => console.log(h))"
```

```bash
cat > .env <<EOF
SESSION_SECRET=smoke-test-secret
ADMIN_PASSWORD_HASH=<paste the hash printed above>
NETLIFY_API_TOKEN=unused-for-this-smoke-test
RESEND_API_KEY=unused-for-this-smoke-test
RESEND_FROM_EMAIL=no-reply@example.com
PUBLIC_BASE_URL=https://localhost:8443
PORT=3000
SECURE_COOKIES=true
DOMAIN=localhost
EOF
```

Bring the stack up:

```bash
mkdir -p projects
docker compose up -d --build
sleep 3
docker compose ps
```

Expected: both `app` and `caddy` show as running.

- [ ] **Step 5: Verify HTTPS termination and proxying actually work**

```bash
curl -sk -o /dev/null -w "%{http_code}\n" https://localhost:8443/admin/index.html
# Expected: 200 (Caddy terminated TLS with its internal CA for "localhost" and
# proxied to the app container; -k skips verifying that internal, not
# publicly-trusted CA, which is expected and correct for this local check)

curl -sk http://localhost:8080/admin/index.html -w "\n%{http_code}\n" -o /dev/null
# Expected: also 200 or a redirect to https — Caddy's automatic HTTPS setup
# redirects plain HTTP to HTTPS by default; either outcome (redirect or direct
# 200) confirms Caddy is alive and reachable on the plain-HTTP port too
```

```bash
docker compose logs caddy | tail -20
```

Expected: no TLS/certificate errors for the `localhost` case (Caddy's internal-CA path for `localhost` never attempts a real ACME challenge, so there's nothing that can fail against Let's Encrypt in this local check).

- [ ] **Step 6: Verify `SECURE_COOKIES=true` actually reaches the app through Compose**

```bash
curl -sk -X POST https://localhost:8443/api/admin/login \
  -H "Content-Type: application/json" \
  -d '{"password":"smoke-test-password"}' \
  -D - -o /dev/null | grep -i "set-cookie"
```

Expected: the `Set-Cookie` header for the admin session includes `Secure` (confirms `env.secureCookies` from Task 1, sourced through Compose's `env_file`, genuinely reached `createApp`'s cookie-setting code — this is the real end-to-end proof the Plan 4a TODO is actually closed, not just unit-tested in isolation).

- [ ] **Step 7: Tear down and clean up**

```bash
docker compose down
rm -f docker-compose.override.yml .env
```

Confirm via `docker ps` that only the pre-existing, unrelated containers remain running, and via `git status` that neither `.env` nor `docker-compose.override.yml` are present or staged.

- [ ] **Step 8: Commit**

```bash
git add docker-compose.yml Caddyfile .env.example
git commit -m "feat: add docker-compose.yml with Caddy reverse proxy for automatic HTTPS"
```

---

### Task 5: Backup script

**Files:**
- Create: `scripts/backup-projects.sh`
- Test: manual, described in this task (bash script — no unit test framework applies)

**Interfaces:**
- Consumes: the `projects/` directory (read-only).
- Produces: a `.tar.gz` archive under a configurable backup output directory; optionally rsyncs that archive to a remote destination when `BACKUP_REMOTE` is set. Meant to be invoked manually or via a cron entry the operator adds on the VPS — this plan does not modify any system crontab.

- [ ] **Step 1: Write `scripts/backup-projects.sh`**

```bash
#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECTS_DIR="${PROJECTS_DIR:-${SCRIPT_DIR}/../projects}"
BACKUP_DIR="${BACKUP_DIR:-${SCRIPT_DIR}/../backups}"

if [ ! -d "$PROJECTS_DIR" ]; then
  echo "Erreur : dossier projects introuvable à ${PROJECTS_DIR}" >&2
  exit 1
fi

TIMESTAMP=$(date -u +%Y%m%dT%H%M%SZ)
ARCHIVE_NAME="projects-backup-${TIMESTAMP}.tar.gz"

mkdir -p "$BACKUP_DIR"
tar -czf "${BACKUP_DIR}/${ARCHIVE_NAME}" -C "$(dirname "$PROJECTS_DIR")" "$(basename "$PROJECTS_DIR")"
echo "Backup écrit : ${BACKUP_DIR}/${ARCHIVE_NAME}"

if [ -n "${BACKUP_REMOTE:-}" ]; then
  rsync -az "${BACKUP_DIR}/${ARCHIVE_NAME}" "${BACKUP_REMOTE}"
  echo "Synchronisé vers : ${BACKUP_REMOTE}"
fi
```

- [ ] **Step 2: Make it executable**

```bash
chmod +x scripts/backup-projects.sh
```

- [ ] **Step 3: Test locally with fake project data**

```bash
rm -rf /tmp/cmstatic-backup-check && mkdir -p /tmp/cmstatic-backup-check/projects/le-basilic
echo '{"name":"Le Basilic"}' > /tmp/cmstatic-backup-check/projects/le-basilic/config.json

PROJECTS_DIR=/tmp/cmstatic-backup-check/projects \
BACKUP_DIR=/tmp/cmstatic-backup-check/backups \
  ./scripts/backup-projects.sh
```

Expected output: `Backup écrit : /tmp/cmstatic-backup-check/backups/projects-backup-<timestamp>.tar.gz` (no `Synchronisé` line, since `BACKUP_REMOTE` is unset).

```bash
tar -tzf /tmp/cmstatic-backup-check/backups/projects-backup-*.tar.gz
```

Expected: lists `projects/le-basilic/config.json` (or `projects/le-basilic/` and the file within it) — confirms the archive actually contains the project data, not an empty or wrongly-rooted tarball.

- [ ] **Step 4: Confirm the missing-directory error path**

```bash
PROJECTS_DIR=/tmp/cmstatic-backup-check/does-not-exist \
BACKUP_DIR=/tmp/cmstatic-backup-check/backups \
  ./scripts/backup-projects.sh; echo "exit code: $?"
```

Expected: prints the French error message to stderr and exits non-zero (`exit code: 1`), never attempts `tar` against a nonexistent source.

- [ ] **Step 5: Clean up**

```bash
rm -rf /tmp/cmstatic-backup-check
```

- [ ] **Step 6: Commit**

```bash
git add scripts/backup-projects.sh
git commit -m "feat: add projects/ backup script (tar + optional rsync)"
```

---

### Task 6: Full-stack verification — volume persistence and backup against a live stack

**Files:** none created or modified — this task verifies Tasks 1-5 together, end to end, against the real Docker Compose stack.

**Interfaces:** none new.

- [ ] **Step 1: Run the full automated suite one more time**

Run: `node_modules/.bin/vitest run && node_modules/.bin/tsc --noEmit`
Expected: all tests pass, typecheck clean.

- [ ] **Step 2: Bring the stack up again (same override pattern as Task 4, to avoid the unrelated local containers on ports 80/443)**

```bash
cat > docker-compose.override.yml <<'EOF'
services:
  caddy:
    ports:
      - "8080:80"
      - "8443:443"
EOF

node -e "require('bcrypt').hash('smoke-test-password', 12).then(h => console.log(h))"
```

```bash
cat > .env <<EOF
SESSION_SECRET=smoke-test-secret
ADMIN_PASSWORD_HASH=<paste the hash printed above>
NETLIFY_API_TOKEN=unused-for-this-smoke-test
RESEND_API_KEY=unused-for-this-smoke-test
RESEND_FROM_EMAIL=no-reply@example.com
PUBLIC_BASE_URL=https://localhost:8443
PORT=3000
SECURE_COOKIES=true
DOMAIN=localhost
EOF

mkdir -p projects
docker compose up -d --build
sleep 3
```

- [ ] **Step 3: Create real data through the running stack**

```bash
curl -sk -c /tmp/cmstatic-cookies.txt -X POST https://localhost:8443/api/admin/login \
  -H "Content-Type: application/json" -d '{"password":"smoke-test-password"}' -o /dev/null

curl -sk -b /tmp/cmstatic-cookies.txt https://localhost:8443/api/admin/projects
# Expected: {"projects":[]}  — confirms the (relocated, per Task 2) registry
# file loads correctly with no projects yet, through the live container.
```

Confirm on the HOST that the relocated registry path is genuinely being used, not silently falling back to some other location:

```bash
docker compose exec app ls /app/projects
# Expected: no error (the directory exists inside the container, bind-mounted
# from the host's ./projects — even with zero projects created yet, the
# directory itself must be listable since it's the volume mount point)
```

- [ ] **Step 4: Verify `projects/` volume persistence across a container restart**

```bash
docker compose restart app
sleep 2
curl -sk -b /tmp/cmstatic-cookies.txt https://localhost:8443/api/admin/projects
# Expected: same {"projects":[]} response as before the restart — proves the
# bind mount, not container-local ephemeral storage, is what's actually being
# read/written (an ephemeral-storage bug would still return the same *empty*
# result here, since nothing was ever created — see Step 5 for the version of
# this check that actually creates a project first, which is the real proof)
```

Since this environment has no real Netlify/Resend credentials to complete a full "create project" flow end-to-end, prove persistence more directly by writing a file into the mounted directory from the HOST and reading it back from INSIDE the container after a restart:

```bash
echo '{"projects":[{"slug":"persistence-check","name":"Persistence Check","languages":["fr"],"createdAt":"2026-01-01T00:00:00.000Z","lastPublishedAt":null,"liveUrl":null}]}' > projects/projects.json

docker compose restart app
sleep 2

curl -sk -b /tmp/cmstatic-cookies.txt https://localhost:8443/api/admin/projects
# Expected: the response now includes "persistence-check" — proves data
# written to the host's ./projects directory survives a container restart and
# is read from the correct (Task 2-relocated) path by the running app.
```

- [ ] **Step 5: Verify the backup script against the live, mounted `projects/` directory**

```bash
BACKUP_DIR=/tmp/cmstatic-live-backup ./scripts/backup-projects.sh
tar -tzf /tmp/cmstatic-live-backup/projects-backup-*.tar.gz | grep projects.json
```

Expected: the archive contains `projects/projects.json`, and (via `tar -xzO`) its content matches the `persistence-check` entry written in Step 4 — confirms the backup script operates correctly against the exact directory the live Docker stack is using, not a stale or differently-located copy.

```bash
tar -xzO -f /tmp/cmstatic-live-backup/projects-backup-*.tar.gz projects/projects.json
```

Expected: prints the JSON containing `"persistence-check"`.

- [ ] **Step 6: Tear down and clean up everything created during this verification**

```bash
docker compose down
rm -f docker-compose.override.yml .env
rm -rf /tmp/cmstatic-cookies.txt /tmp/cmstatic-live-backup
rm -f projects/projects.json
```

Confirm via `docker ps` that only the pre-existing, unrelated containers remain, and via `git status` that the working tree is clean (no `.env`, no `docker-compose.override.yml`, no stray `projects/projects.json` left staged or present — `projects/` itself is gitignored so `projects.json` inside it was never trackable, but delete it anyway so a later `npm run dev` doesn't pick up this plan's fake `persistence-check` entry).

---

## What Plan 5 does not cover

Actually provisioning a real VPS, pointing DNS at it, or running `docker compose up` against a live public server — this plan produces and locally verifies the deployment artifacts (Dockerfile, Compose stack, backup script) an operator runs themselves on whatever VPS they choose; it does not include VPS-provider-specific setup (e.g. Hetzner console steps) since that's an operational task outside this codebase's scope, not an implementation task. This is the final plan in the original 5-plan sequence (Plans 3 and 4 were each later split into API/UI halves during execution, making 6 plans total).

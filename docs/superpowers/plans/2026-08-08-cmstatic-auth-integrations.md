# CMStatic — Plan 2/5 : Auth + intégrations externes (Netlify, Resend, images)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and unit-test the auth primitives (password hashing, stateless JWT sessions, single-use magic-link tokens) and the external-service clients (Netlify site creation/deploy, Resend email sending, image optimization, zip building) that the admin and editor HTTP layers (Plans 3–4) will wire into routes.

**Architecture:** Plain TypeScript modules under `src/utils` and `src/services`, continuing Plan 1's pattern: every function takes its secrets/credentials/roots as explicit parameters — no module reads `process.env` directly, no hidden globals except the magic-link token store, which is deliberately an in-process `Map` (a session-lifetime cache, not durable state, exactly as the design spec requires). External APIs (Netlify, Resend) are called via Node's built-in `fetch` and the official `resend` SDK respectively; both are exercised in tests via mocks (stubbed `fetch`, mocked `Resend` class) — no real network calls in the test suite. No Express, no HTTP routes, no `.env` loading yet — those arrive in Plan 3.

**Tech Stack:** Node.js 20+ built-in `fetch`, `bcrypt`, `jsonwebtoken`, `resend`, `sharp`, `adm-zip` — all already installed as dependencies in Plan 1's `package.json`. Vitest for tests, with `vi.stubGlobal`/`vi.mock` for the two external APIs.

## Global Constraints

- No database — the only stateful store introduced in this plan is the in-memory magic-link token map; everything else is a pure or file/network I/O function.
- Every function takes its secrets as explicit parameters (session secret, Netlify API token, Resend API key) — never reads `process.env` inside `src/utils` or `src/services`. Loading and validating real env vars is Plan 3's job (`src/config/env.ts`), not this plan's.
- Magic-link tokens: random, expire after `MAGIC_LINK_TTL_MS` (15 minutes, already defined in `src/config/constants.ts` from Plan 1), single-use (consuming a token invalidates it immediately, whether or not it was still valid).
- Image optimization: resize only when wider than `MAX_IMAGE_WIDTH_PX` (2000px, already defined in `src/config/constants.ts` from Plan 1); never upscale.
- External API errors (Netlify, Resend) must surface as typed `Error` subclasses with a clear, specific message — never swallowed, never a generic crash. This plan does not add user-facing error message translation (zero-jargon client-facing text) — that's the HTTP layer's job in Plans 3–4.
- Rate limiting for magic-link requests is explicitly OUT OF SCOPE for this plan — it needs a real Express route to attach to and is built in Plan 4 alongside the editor auth route.

---

### Task 1: Password hashing (`src/utils/password.ts`)

**Files:**
- Create: `src/utils/password.ts`
- Test: `tests/unit/password.test.ts`

**Interfaces:**
- Produces: `hashPassword(password: string): Promise<string>`, `verifyPassword(password: string, hash: string): Promise<boolean>` — consumed by the admin login route in Plan 3, which compares the submitted password against `ADMIN_PASSWORD_HASH` (an env var holding the output of `hashPassword`, generated once by the freelancer).

- [ ] **Step 1: Write the failing test**

```typescript
// tests/unit/password.test.ts
import { describe, it, expect } from 'vitest';
import { hashPassword, verifyPassword } from '../../src/utils/password';

describe('hashPassword / verifyPassword', () => {
  it('hashes a password and verifies the correct password against it', async () => {
    const hash = await hashPassword('correct horse battery staple');
    expect(hash).not.toBe('correct horse battery staple');
    expect(await verifyPassword('correct horse battery staple', hash)).toBe(true);
  });

  it('rejects an incorrect password', async () => {
    const hash = await hashPassword('correct horse battery staple');
    expect(await verifyPassword('wrong password', hash)).toBe(false);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/password.test.ts`
Expected: FAIL — `Cannot find module '../../src/utils/password'`.

- [ ] **Step 3: Write the implementation**

```typescript
// src/utils/password.ts
import bcrypt from 'bcrypt';

const SALT_ROUNDS = 12;

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, SALT_ROUNDS);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/password.test.ts`
Expected: PASS (2 tests). bcrypt hashing at 12 rounds takes roughly 100-300ms per call — this is expected, not a hang.

- [ ] **Step 5: Commit**

```bash
git add src/utils/password.ts tests/unit/password.test.ts
git commit -m "feat: add bcrypt password hashing utility"
```

---

### Task 2: Stateless JWT sessions (`src/utils/jwt.ts`)

**Files:**
- Create: `src/utils/jwt.ts`
- Test: `tests/unit/jwt.test.ts`

**Interfaces:**
- Produces: `signSession<T extends object>(payload: T, secret: string, expiresInSeconds: number, type: SessionType): string`, `verifySession<T>(token: string, secret: string, expectedType: SessionType): T | null` (`SessionType = 'admin' | 'client'`) — consumed by the admin session cookie (Plan 3, `SESSION_TTL_SECONDS` already defined in `src/config/constants.ts`, `type: 'admin'`) and the client editor session cookie (Plan 4, `type: 'client'`). **Amended after this plan's final review:** the original TDD steps below show the task as first implemented (2-arg `verifySession`); the shipped signature adds the `type`/`expectedType` claim so an admin token and a client token can never be confused — see commit `fb49193`.

- [ ] **Step 1: Write the failing test**

```typescript
// tests/unit/jwt.test.ts
import { describe, it, expect } from 'vitest';
import { signSession, verifySession } from '../../src/utils/jwt';

describe('signSession / verifySession', () => {
  const secret = 'test-secret';

  it('round-trips a payload signed with the correct secret', () => {
    const token = signSession({ role: 'admin' }, secret, 3600);
    const result = verifySession<{ role: string }>(token, secret);
    expect(result?.role).toBe('admin');
  });

  it('returns null when verifying with the wrong secret', () => {
    const token = signSession({ role: 'admin' }, secret, 3600);
    expect(verifySession(token, 'wrong-secret')).toBeNull();
  });

  it('returns null for an already-expired token', () => {
    const token = signSession({ role: 'admin' }, secret, -1);
    expect(verifySession(token, secret)).toBeNull();
  });

  it('returns null for a garbage string that is not a valid JWT', () => {
    expect(verifySession('not-a-jwt', secret)).toBeNull();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/jwt.test.ts`
Expected: FAIL — `Cannot find module '../../src/utils/jwt'`.

- [ ] **Step 3: Write the implementation**

```typescript
// src/utils/jwt.ts
import jwt from 'jsonwebtoken';

export function signSession<T extends object>(payload: T, secret: string, expiresInSeconds: number): string {
  return jwt.sign(payload, secret, { expiresIn: expiresInSeconds });
}

export function verifySession<T>(token: string, secret: string): T | null {
  try {
    return jwt.verify(token, secret) as T;
  } catch {
    return null;
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/jwt.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/utils/jwt.ts tests/unit/jwt.test.ts
git commit -m "feat: add stateless JWT session sign/verify utility"
```

---

### Task 3: Magic-link token store (`src/services/magicLinkStore.ts`)

**Files:**
- Create: `src/services/magicLinkStore.ts`
- Test: `tests/unit/magicLinkStore.test.ts`

**Interfaces:**
- Consumes: `MAGIC_LINK_TTL_MS` from `src/config/constants` (already in the codebase from Plan 1, value `15 * 60 * 1000`).
- Produces: `createToken(slug: string, email: string): string`, `consumeToken(token: string): { slug: string; email: string } | null` — consumed by the editor auth routes in Plan 4 (request-link endpoint calls `createToken` and emails it via `resendClient`; verify-link endpoint calls `consumeToken`).

This is the one deliberately stateful module in this plan: an in-process `Map`, not durable storage. A server restart during the 15-minute window invalidates any pending link — this is accepted (see design spec), not a bug to fix.

- [ ] **Step 1: Write the failing test**

```typescript
// tests/unit/magicLinkStore.test.ts
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createToken, consumeToken } from '../../src/services/magicLinkStore';

describe('createToken / consumeToken', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('creates a token that can be consumed exactly once', () => {
    const token = createToken('le-basilic', 'client@lebasilic.fr');
    expect(consumeToken(token)).toEqual({ slug: 'le-basilic', email: 'client@lebasilic.fr' });
    expect(consumeToken(token)).toBeNull();
  });

  it('returns null for a token that was never issued', () => {
    expect(consumeToken('unknown-token')).toBeNull();
  });

  it('returns null when consuming a token after its TTL has elapsed', () => {
    vi.useFakeTimers();
    const token = createToken('le-basilic', 'client@lebasilic.fr');
    vi.advanceTimersByTime(16 * 60 * 1000);
    expect(consumeToken(token)).toBeNull();
  });

  it('generates a different token on every call', () => {
    const a = createToken('le-basilic', 'client@lebasilic.fr');
    const b = createToken('le-basilic', 'client@lebasilic.fr');
    expect(a).not.toBe(b);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/magicLinkStore.test.ts`
Expected: FAIL — `Cannot find module '../../src/services/magicLinkStore'`.

- [ ] **Step 3: Write the implementation**

```typescript
// src/services/magicLinkStore.ts
import { randomBytes } from 'node:crypto';
import { MAGIC_LINK_TTL_MS } from '../config/constants';

interface MagicLinkEntry {
  slug: string;
  email: string;
  expiresAt: number;
}

// In-process, session-lifetime cache — deliberately not durable.
// A restart during the TTL window invalidates any pending link (accepted, see design spec).
const tokens = new Map<string, MagicLinkEntry>();

export function createToken(slug: string, email: string): string {
  const token = randomBytes(32).toString('hex');
  tokens.set(token, { slug, email, expiresAt: Date.now() + MAGIC_LINK_TTL_MS });
  return token;
}

export function consumeToken(token: string): { slug: string; email: string } | null {
  const entry = tokens.get(token);
  if (!entry) return null;
  tokens.delete(token);
  if (Date.now() > entry.expiresAt) return null;
  return { slug: entry.slug, email: entry.email };
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/magicLinkStore.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/services/magicLinkStore.ts tests/unit/magicLinkStore.test.ts
git commit -m "feat: add in-memory single-use magic-link token store"
```

---

### Task 4: Resend email client (`src/services/resendClient.ts`)

**Files:**
- Create: `src/services/resendClient.ts`
- Test: `tests/unit/resendClient.test.ts`

**Interfaces:**
- Produces: `ResendApiError` (Error subclass), `sendMagicLinkEmail(params: { apiKey: string; from: string; to: string; link: string }): Promise<void>` — consumed by the editor request-link route in Plan 4, which supplies `apiKey`/`from` from env vars (loaded in Plan 3's `env.ts`) and `to`/`link` from the request.

- [ ] **Step 1: Write the failing test**

```typescript
// tests/unit/resendClient.test.ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const sendMock = vi.fn();

vi.mock('resend', () => ({
  Resend: vi.fn().mockImplementation(() => ({
    emails: { send: sendMock },
  })),
}));

import { sendMagicLinkEmail, ResendApiError } from '../../src/services/resendClient';

describe('sendMagicLinkEmail', () => {
  beforeEach(() => {
    sendMock.mockReset();
  });

  it('sends an email containing the magic link and resolves when Resend succeeds', async () => {
    sendMock.mockResolvedValue({ data: { id: 'email-1' }, error: null });

    await expect(
      sendMagicLinkEmail({
        apiKey: 'key',
        from: 'no-reply@example.com',
        to: 'client@lebasilic.fr',
        link: 'https://example.com/edit/le-basilic/verify?token=abc',
      })
    ).resolves.toBeUndefined();

    expect(sendMock).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'client@lebasilic.fr', from: 'no-reply@example.com' })
    );
    expect(sendMock.mock.calls[0][0].html).toContain('https://example.com/edit/le-basilic/verify?token=abc');
  });

  it('throws a ResendApiError when Resend reports an error', async () => {
    sendMock.mockResolvedValue({ data: null, error: { message: 'Invalid API key' } });

    await expect(
      sendMagicLinkEmail({ apiKey: 'bad-key', from: 'no-reply@example.com', to: 'client@lebasilic.fr', link: 'https://example.com/x' })
    ).rejects.toThrow(ResendApiError);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/resendClient.test.ts`
Expected: FAIL — `Cannot find module '../../src/services/resendClient'`.

- [ ] **Step 3: Write the implementation**

```typescript
// src/services/resendClient.ts
import { Resend } from 'resend';

export class ResendApiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ResendApiError';
  }
}

export interface SendMagicLinkParams {
  apiKey: string;
  from: string;
  to: string;
  link: string;
}

export async function sendMagicLinkEmail(params: SendMagicLinkParams): Promise<void> {
  const resend = new Resend(params.apiKey);
  const result = await resend.emails.send({
    from: params.from,
    to: params.to,
    subject: 'Votre lien de connexion',
    html: `<p>Cliquez sur ce lien pour vous connecter : <a href="${params.link}">${params.link}</a></p><p>Ce lien expire dans 15 minutes.</p>`,
  });

  if (result.error) {
    throw new ResendApiError(`Échec de l'envoi de l'email via Resend : ${result.error.message}`);
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/resendClient.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add src/services/resendClient.ts tests/unit/resendClient.test.ts
git commit -m "feat: add Resend client for sending magic-link emails"
```

---

### Task 5: Netlify client — create site (`src/services/netlifyClient.ts`)

**Files:**
- Create: `src/services/netlifyClient.ts`
- Test: `tests/unit/netlifyClient.test.ts`

**Interfaces:**
- Produces: `NetlifyApiError` (Error subclass with a `status?: number` field), `NetlifySiteInfo { siteId: string; siteName: string; url: string }`, `createSite(name: string, apiToken: string): Promise<NetlifySiteInfo>` — consumed by the admin "new project" route in Plan 3, which stores the returned `NetlifySiteInfo` into the project's `config.json` (`NetlifyInfo` type, already defined in `src/types/project.ts` from Plan 1 — field names match: `siteId`/`siteName`/`url`).

- [ ] **Step 1: Write the failing test**

```typescript
// tests/unit/netlifyClient.test.ts
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createSite, NetlifyApiError } from '../../src/services/netlifyClient';

describe('createSite', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('creates a site and returns its id, name, and url', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ id: 'site-123', name: 'le-basilic', ssl_url: 'https://le-basilic.netlify.app' }),
        { status: 200 }
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await createSite('le-basilic', 'fake-token');

    expect(result).toEqual({ siteId: 'site-123', siteName: 'le-basilic', url: 'https://le-basilic.netlify.app' });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.netlify.com/api/v1/sites',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ Authorization: 'Bearer fake-token' }),
      })
    );
  });

  it('throws a NetlifyApiError carrying the HTTP status when Netlify rejects the request', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('Invalid access token', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(createSite('le-basilic', 'bad-token')).rejects.toMatchObject({
      name: 'NetlifyApiError',
      status: 401,
    });
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/netlifyClient.test.ts`
Expected: FAIL — `Cannot find module '../../src/services/netlifyClient'`.

- [ ] **Step 3: Write the implementation**

```typescript
// src/services/netlifyClient.ts
const NETLIFY_API_BASE = 'https://api.netlify.com/api/v1';

export class NetlifyApiError extends Error {
  status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = 'NetlifyApiError';
    this.status = status;
  }
}

export interface NetlifySiteInfo {
  siteId: string;
  siteName: string;
  url: string;
}

async function readErrorBody(res: Response): Promise<string> {
  try {
    return await res.text();
  } catch {
    return '';
  }
}

export async function createSite(name: string, apiToken: string): Promise<NetlifySiteInfo> {
  const res = await fetch(`${NETLIFY_API_BASE}/sites`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ name }),
  });

  if (!res.ok) {
    throw new NetlifyApiError(`Netlify createSite failed (${res.status}): ${await readErrorBody(res)}`, res.status);
  }

  const data = (await res.json()) as { id: string; name: string; ssl_url?: string; url: string };
  return { siteId: data.id, siteName: data.name, url: data.ssl_url ?? data.url };
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/netlifyClient.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add src/services/netlifyClient.ts tests/unit/netlifyClient.test.ts
git commit -m "feat: add Netlify client for site creation"
```

---

### Task 6: Netlify client — deploy (extend `src/services/netlifyClient.ts`)

**Files:**
- Modify: `src/services/netlifyClient.ts`
- Modify: `tests/unit/netlifyClient.test.ts`

**Interfaces:**
- Consumes: `NetlifyApiError`, `NETLIFY_API_BASE`, `readErrorBody` (Task 5, same file).
- Produces: `NetlifyDeployResult { deployId: string; state: string; deployUrl: string }`, `deploySite(siteId: string, zipBuffer: Buffer, apiToken: string): Promise<NetlifyDeployResult>` — consumed by the editor "Publier" route in Plan 4, which passes the zip built by `zipService.zipDirectory` (Task 8, this plan).

- [ ] **Step 1: Write the failing test**

Append to `tests/unit/netlifyClient.test.ts` (add a new `describe` block below the existing `describe('createSite', ...)`, keeping it intact):

```typescript
// Append to tests/unit/netlifyClient.test.ts, below the existing describe('createSite', ...) block:

describe('deploySite', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('deploys a zip buffer and returns the deploy id, state, and url', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ id: 'deploy-456', state: 'building', deploy_ssl_url: 'https://deploy-456--le-basilic.netlify.app' }),
        { status: 200 }
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await deploySite('site-123', Buffer.from('fake zip content'), 'fake-token');

    expect(result).toEqual({
      deployId: 'deploy-456',
      state: 'building',
      deployUrl: 'https://deploy-456--le-basilic.netlify.app',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.netlify.com/api/v1/sites/site-123/deploys',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ Authorization: 'Bearer fake-token', 'Content-Type': 'application/zip' }),
      })
    );
  });

  it('throws a NetlifyApiError when the site is not found', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('Site not found', { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(deploySite('missing-site', Buffer.from('x'), 'fake-token')).rejects.toMatchObject({
      name: 'NetlifyApiError',
      status: 404,
    });
  });
});
```

Also update the top import line to include `deploySite`:

```typescript
// tests/unit/netlifyClient.test.ts, top of file:
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createSite, deploySite, NetlifyApiError } from '../../src/services/netlifyClient';
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/netlifyClient.test.ts`
Expected: FAIL — `deploySite is not exported` (or similar) from `../../src/services/netlifyClient`.

- [ ] **Step 3: Extend the implementation**

Append to `src/services/netlifyClient.ts` (below the existing `createSite`):

```typescript
// Append to src/services/netlifyClient.ts:

export interface NetlifyDeployResult {
  deployId: string;
  state: string;
  deployUrl: string;
}

export async function deploySite(siteId: string, zipBuffer: Buffer, apiToken: string): Promise<NetlifyDeployResult> {
  const res = await fetch(`${NETLIFY_API_BASE}/sites/${siteId}/deploys`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiToken}`,
      'Content-Type': 'application/zip',
    },
    body: zipBuffer,
  });

  if (!res.ok) {
    throw new NetlifyApiError(`Netlify deploy failed (${res.status}): ${await readErrorBody(res)}`, res.status);
  }

  const data = (await res.json()) as { id: string; state: string; deploy_ssl_url?: string; deploy_url: string };
  return { deployId: data.id, state: data.state, deployUrl: data.deploy_ssl_url ?? data.deploy_url };
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/netlifyClient.test.ts`
Expected: PASS (4 tests: 2 `createSite` + 2 `deploySite`).

- [ ] **Step 5: Commit**

```bash
git add src/services/netlifyClient.ts tests/unit/netlifyClient.test.ts
git commit -m "feat: add Netlify client deploy support"
```

---

### Task 7: Image optimization (`src/services/imageService.ts`)

**Files:**
- Create: `src/services/imageService.ts`
- Test: `tests/unit/imageService.test.ts`

**Interfaces:**
- Consumes: `MAX_IMAGE_WIDTH_PX` from `src/config/constants` (already in the codebase from Plan 1, value `2000`).
- Produces: `optimizeImage(input: Buffer): Promise<{ buffer: Buffer; format: string }>` — consumed by the editor image-upload route in Plan 4, applied to every client-uploaded image before it's saved to `projects/<slug>/assets/`; `format` (re-derived from the actual output, e.g. an SVG upload rasterizes to `'png'`) tells the caller which file extension to use. **Amended after this plan's final review:** the original TDD steps below show the task as first implemented (bare `Promise<Buffer>`); the shipped signature returns `{ buffer, format }` so the caller never writes the wrong bytes under the wrong extension — see commit `9a46868`.

- [ ] **Step 1: Write the failing test**

```typescript
// tests/unit/imageService.test.ts
import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import { optimizeImage } from '../../src/services/imageService';

describe('optimizeImage', () => {
  it('resizes an image wider than the max width down to the max width', async () => {
    const input = await sharp({
      create: { width: 3000, height: 1000, channels: 3, background: { r: 255, g: 0, b: 0 } },
    })
      .jpeg()
      .toBuffer();

    const output = await optimizeImage(input);
    const outputMeta = await sharp(output).metadata();

    expect(outputMeta.width).toBe(2000);
  });

  it('leaves an image narrower than the max width unresized', async () => {
    const input = await sharp({
      create: { width: 800, height: 600, channels: 3, background: { r: 0, g: 255, b: 0 } },
    })
      .png()
      .toBuffer();

    const output = await optimizeImage(input);
    const outputMeta = await sharp(output).metadata();

    expect(outputMeta.width).toBe(800);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/imageService.test.ts`
Expected: FAIL — `Cannot find module '../../src/services/imageService'`.

- [ ] **Step 3: Write the implementation**

```typescript
// src/services/imageService.ts
import sharp from 'sharp';
import { MAX_IMAGE_WIDTH_PX } from '../config/constants';

export async function optimizeImage(input: Buffer): Promise<Buffer> {
  const image = sharp(input);
  const metadata = await image.metadata();

  if (metadata.width && metadata.width > MAX_IMAGE_WIDTH_PX) {
    image.resize({ width: MAX_IMAGE_WIDTH_PX });
  }

  return image.toBuffer();
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/imageService.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add src/services/imageService.ts tests/unit/imageService.test.ts
git commit -m "feat: add image optimization (resize above max width) via sharp"
```

---

### Task 8: Zip building (`src/services/zipService.ts`)

**Files:**
- Create: `src/services/zipService.ts`
- Test: `tests/unit/zipService.test.ts`

**Interfaces:**
- Produces: `zipDirectory(dirPath: string): Promise<Buffer>` — consumed by the editor "Publier" route in Plan 4 (zips `dist/` before calling `netlifyClient.deploySite`) and the admin "Exporter le site" route in Plan 3 (zips the final exported site).

- [ ] **Step 1: Write the failing test**

```typescript
// tests/unit/zipService.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import AdmZip from 'adm-zip';
import { zipDirectory } from '../../src/services/zipService';

let dir: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-zip-'));
  await fs.mkdir(path.join(dir, 'sub'), { recursive: true });
  await fs.writeFile(path.join(dir, 'index.html'), '<h1>Hello</h1>', 'utf-8');
  await fs.writeFile(path.join(dir, 'sub', 'about.html'), '<h1>About</h1>', 'utf-8');
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe('zipDirectory', () => {
  it('zips every file in the directory tree with paths relative to the root', async () => {
    const buffer = await zipDirectory(dir);
    const zip = new AdmZip(buffer);
    const entries = zip.getEntries().map((e) => e.entryName).sort();

    expect(entries).toEqual(['index.html', 'sub/about.html']);
    expect(zip.readAsText('index.html')).toBe('<h1>Hello</h1>');
    expect(zip.readAsText('sub/about.html')).toBe('<h1>About</h1>');
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/zipService.test.ts`
Expected: FAIL — `Cannot find module '../../src/services/zipService'`.

- [ ] **Step 3: Write the implementation**

```typescript
// src/services/zipService.ts
import AdmZip from 'adm-zip';
import { promises as fs } from 'node:fs';
import path from 'node:path';

async function walkFiles(dir: string, base = dir): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walkFiles(full, base)));
    } else {
      files.push(path.relative(base, full));
    }
  }
  return files;
}

export async function zipDirectory(dirPath: string): Promise<Buffer> {
  const zip = new AdmZip();
  const files = await walkFiles(dirPath);
  for (const relFile of files) {
    const contents = await fs.readFile(path.join(dirPath, relFile));
    zip.addFile(relFile.split(path.sep).join('/'), contents);
  }
  return zip.toBuffer();
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/zipService.test.ts`
Expected: PASS (1 test).

- [ ] **Step 5: Run the full test suite and typecheck**

Run: `npm run typecheck && npm test`
Expected: typecheck passes with no errors; all test files pass (Plan 1's 8 files plus this plan's 7: password, jwt, magicLinkStore, resendClient, netlifyClient, imageService, zipService).

- [ ] **Step 6: Commit**

```bash
git add src/services/zipService.ts tests/unit/zipService.test.ts
git commit -m "feat: add zip building for publish/export"
```

---

## What Plan 2 does not cover

No Express server, no HTTP routes, no `.env` loading/validation (`src/config/env.ts` is Plan 3), no rate limiting (Plan 4, alongside the route it protects), no wiring of these services into an actual request/response cycle. This plan's deliverable is a fully unit-tested library of auth and external-API functions — all credentials passed as explicit parameters, all external calls mocked in tests — that Plans 3 and 4 import and wire into routes.

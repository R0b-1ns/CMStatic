export interface AppEnv {
  sessionSecret: string;
  adminPasswordHash: string;
  netlifyApiToken: string;
  resendApiKey: string;
  resendFromEmail: string;
  publicBaseUrl: string;
  secureCookies: boolean;
  anthropicApiKey: string;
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
    // Optional: not in REQUIRED_VARS. Absent means the "Extract with AI"
    // admin feature is disabled (503 at request time), not a boot failure.
    anthropicApiKey: source.ANTHROPIC_API_KEY ?? '',
    port,
  };
}

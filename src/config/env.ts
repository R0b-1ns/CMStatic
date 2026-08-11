export interface AppEnv {
  sessionSecret: string;
  adminPasswordHash: string;
  netlifyApiToken: string;
  resendApiKey: string;
  resendFromEmail: string;
  publicBaseUrl: string;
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
    port,
  };
}

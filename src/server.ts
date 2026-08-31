import 'dotenv/config';
import path from 'node:path';
import { loadEnv } from './config/env';
import { createApp } from './app';

const env = loadEnv();

const app = createApp({
  sessionSecret: env.sessionSecret,
  adminPasswordHash: env.adminPasswordHash,
  projectsRoot: path.join(process.cwd(), 'projects'),
  registryPath: path.join(process.cwd(), 'projects', 'projects.json'),
  stagingRoot: path.join(process.cwd(), '.staging'),
  netlifyApiToken: env.netlifyApiToken,
  publicDir: path.join(process.cwd(), 'public'),
  secureCookies: env.secureCookies,
  resendApiKey: env.resendApiKey,
  resendFromEmail: env.resendFromEmail,
  publicBaseUrl: env.publicBaseUrl,
  anthropicApiKey: env.anthropicApiKey,
});

app.listen(env.port, () => {
  console.log(`CMStatic backend listening on port ${env.port}`);
});

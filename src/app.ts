// src/app.ts
import express, { type Express } from 'express';
import cookieParser from 'cookie-parser';
import { errorHandler, HttpError } from './middleware/errorHandler';
import { createAdminAuthMiddleware } from './middleware/adminAuth';
import { createAdminAuthRouter } from './routes/admin/auth.routes';
import { createProjectsRouter } from './routes/admin/projects.routes';
import { createHistoryRouter } from './routes/admin/history.routes';
import { createExportRouter } from './routes/admin/export.routes';
import { createClientAuthMiddleware } from './middleware/clientAuth';
import { createEditorAuthRouter } from './routes/editor/auth.routes';
import { createContentRouter } from './routes/editor/content.routes';
import { createImagesRouter } from './routes/editor/images.routes';
import { createPublishRouter } from './routes/editor/publish.routes';
import { createPagesRouter } from './routes/pages.routes';

export interface AppConfig {
  sessionSecret: string;
  adminPasswordHash: string;
  projectsRoot: string;
  registryPath: string;
  stagingRoot: string;
  netlifyApiToken: string;
  publicDir: string;
  secureCookies: boolean;
  resendApiKey: string;
  resendFromEmail: string;
  publicBaseUrl: string;
}

export function createApp(config: AppConfig): Express {
  const app = express();
  // Higher than Express's 100kb default: POST /api/admin/projects carries the
  // full scanned ContentMap for potentially multi-page, multi-language sites.
  app.use(express.json({ limit: '5mb' }));
  app.use(cookieParser());
  app.use(express.static(config.publicDir));

  app.use(
    '/api/admin',
    createAdminAuthRouter(config.sessionSecret, config.adminPasswordHash, config.secureCookies)
  );

  const adminAuth = createAdminAuthMiddleware(config.sessionSecret);
  const projectsDeps = {
    projectsRoot: config.projectsRoot,
    registryPath: config.registryPath,
    stagingRoot: config.stagingRoot,
    netlifyApiToken: config.netlifyApiToken,
  };

  app.use('/api/admin/projects', adminAuth, createProjectsRouter(projectsDeps));
  app.use(
    '/api/admin/projects',
    adminAuth,
    createHistoryRouter({ projectsRoot: config.projectsRoot, netlifyApiToken: config.netlifyApiToken })
  );
  app.use('/api/admin/projects', adminAuth, createExportRouter({ projectsRoot: config.projectsRoot }));

  app.use(
    createPagesRouter({
      projectsRoot: config.projectsRoot,
      sessionSecret: config.sessionSecret,
      secureCookies: config.secureCookies,
      publicDir: config.publicDir,
    })
  );

  app.use(
    '/api/edit',
    createEditorAuthRouter({
      projectsRoot: config.projectsRoot,
      resendApiKey: config.resendApiKey,
      resendFromEmail: config.resendFromEmail,
      publicBaseUrl: config.publicBaseUrl,
    })
  );

  const clientAuth = createClientAuthMiddleware(config.sessionSecret);
  app.use('/api/edit', clientAuth, createContentRouter({ projectsRoot: config.projectsRoot }));
  app.use('/api/edit', clientAuth, createImagesRouter({ projectsRoot: config.projectsRoot }));
  app.use(
    '/api/edit',
    clientAuth,
    createPublishRouter({ projectsRoot: config.projectsRoot, netlifyApiToken: config.netlifyApiToken })
  );

  app.use('/api', (_req, _res, next) => {
    next(new HttpError(404, 'NOT_FOUND', 'Route introuvable'));
  });

  app.use(errorHandler);

  return app;
}

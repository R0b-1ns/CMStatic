// src/routes/pages.routes.ts
import { Router } from 'express';
import path from 'node:path';
import { asyncHandler } from '../middleware/errorHandler';
import { consumeToken } from '../services/magicLinkStore';
import { projectExists, readConfig } from '../services/projectStore';
import { signSession } from '../utils/jwt';
import { CLIENT_SESSION_COOKIE } from '../middleware/clientAuth';
import { SESSION_TTL_SECONDS } from '../config/constants';

export interface PagesRouterDeps {
  projectsRoot: string;
  sessionSecret: string;
  secureCookies: boolean;
  publicDir: string;
}

export function createPagesRouter(deps: PagesRouterDeps): Router {
  const router = Router();

  router.get(
    '/edit/:slug/verify',
    asyncHandler(async (req, res) => {
      const { slug } = req.params;
      const token = typeof req.query.token === 'string' ? req.query.token : '';

      const consumed = token ? consumeToken(token) : null;
      let authorized = false;
      try {
        if (consumed && consumed.slug === slug && (await projectExists(slug, deps.projectsRoot))) {
          const config = await readConfig(slug, deps.projectsRoot);
          authorized = config.authorizedEmails.some((e) => e.toLowerCase() === consumed.email.toLowerCase());
        }
      } catch {
        // This route is browser-facing: ANY verification failure — including an
        // unexpected one such as a corrupt config.json or an unsafe slug — must
        // end in the ?linkError=1 redirect, never a raw JSON error blob from the
        // generic error handler.
        authorized = false;
      }

      if (!consumed || consumed.slug !== slug || !authorized) {
        res.redirect(`/edit/${encodeURIComponent(slug)}?linkError=1`);
        return;
      }

      const sessionToken = signSession(
        { slug, email: consumed.email },
        deps.sessionSecret,
        SESSION_TTL_SECONDS,
        'client'
      );
      res.cookie(CLIENT_SESSION_COOKIE, sessionToken, {
        httpOnly: true,
        secure: deps.secureCookies,
        sameSite: 'lax',
        maxAge: SESSION_TTL_SECONDS * 1000,
      });
      res.redirect(`/edit/${encodeURIComponent(slug)}`);
    })
  );

  router.get('/edit/:slug', (_req, res) => {
    res.sendFile(path.join(deps.publicDir, 'editor', 'index.html'));
  });

  return router;
}

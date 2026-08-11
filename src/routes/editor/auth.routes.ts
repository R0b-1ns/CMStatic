import { Router } from 'express';
import { asyncHandler, HttpError } from '../../middleware/errorHandler';
import { createMagicLinkRateLimiter } from '../../middleware/rateLimit';
import { projectExists, readConfig } from '../../services/projectStore';
import { createToken } from '../../services/magicLinkStore';
import { sendMagicLinkEmail } from '../../services/resendClient';

export interface EditorAuthRouterDeps {
  projectsRoot: string;
  resendApiKey: string;
  resendFromEmail: string;
  publicBaseUrl: string;
}

export function createEditorAuthRouter(deps: EditorAuthRouterDeps): Router {
  const router = Router();

  router.post(
    '/:slug/request-link',
    createMagicLinkRateLimiter(),
    asyncHandler(async (req, res) => {
      const { slug } = req.params;
      const { email } = req.body as { email?: string };
      if (!email) {
        throw new HttpError(400, 'MISSING_EMAIL', 'Email requis');
      }
      const normalizedEmail = email.trim().toLowerCase();

      if (await projectExists(slug, deps.projectsRoot)) {
        const config = await readConfig(slug, deps.projectsRoot);
        const authorized = config.authorizedEmails.some((e) => e.toLowerCase() === normalizedEmail);
        if (authorized) {
          const token = createToken(slug, normalizedEmail);
          const link = `${deps.publicBaseUrl}/edit/${encodeURIComponent(slug)}/verify?token=${token}`;
          await sendMagicLinkEmail({
            apiKey: deps.resendApiKey,
            from: deps.resendFromEmail,
            to: normalizedEmail,
            link,
          });
        }
      }

      // Always the same response, whether or not the project/email was valid —
      // avoids revealing which projects exist or which emails are authorized.
      res.json({ ok: true });
    })
  );

  return router;
}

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

/**
 * Cheap shape check mirroring what assertSafeSlug (src/services/projectStore.ts)
 * accepts: a single path segment that does not start with a dot. Any slug
 * matching this also passes assertSafeSlug, so nothing malformed ever reaches
 * the filesystem layer — where it would throw a plain Error and escape as a raw
 * 500 with an internal message, breaking this route's uniform-response
 * invariant. A non-matching slug is simply treated as "no such project".
 */
const SAFE_SLUG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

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

      if (SAFE_SLUG_PATTERN.test(slug) && (await projectExists(slug, deps.projectsRoot))) {
        const config = await readConfig(slug, deps.projectsRoot);
        const authorized = config.authorizedEmails.some((e) => e.toLowerCase() === normalizedEmail);
        if (authorized) {
          const token = createToken(slug, normalizedEmail);
          const link = `${deps.publicBaseUrl}/edit/${encodeURIComponent(slug)}/verify?token=${token}`;
          try {
            await sendMagicLinkEmail({
              apiKey: deps.resendApiKey,
              from: deps.resendFromEmail,
              to: normalizedEmail,
              link,
            });
          } catch (err) {
            // Never let a Resend failure (bad key, API error, network hiccup) propagate to
            // errorHandler: a 502 there would only ever occur for a genuinely valid
            // (slug, email) pair, making the status/body itself an oracle that leaks
            // exactly the distinction this endpoint must hide. Log server-side instead
            // and fall through to the same {ok:true} response as every other branch.
            console.error(`Failed to send magic link email for ${slug}:`, err);
          }
        }
      }

      // Always the same response, whether or not the project/email was valid —
      // avoids revealing which projects exist or which emails are authorized.
      res.json({ ok: true });
    })
  );

  return router;
}

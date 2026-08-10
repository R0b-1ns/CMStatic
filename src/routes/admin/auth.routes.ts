import { Router } from 'express';
import { verifyPassword } from '../../utils/password';
import { signSession } from '../../utils/jwt';
import { asyncHandler, HttpError } from '../../middleware/errorHandler';
import { ADMIN_SESSION_COOKIE } from '../../middleware/adminAuth';
import { SESSION_TTL_SECONDS } from '../../config/constants';

export function createAdminAuthRouter(sessionSecret: string, adminPasswordHash: string, secureCookies: boolean): Router {
  const router = Router();

  router.post(
    '/login',
    asyncHandler(async (req, res) => {
      const { password } = req.body as { password?: string };
      if (!password) {
        throw new HttpError(400, 'MISSING_PASSWORD', 'Mot de passe requis');
      }
      const valid = await verifyPassword(password, adminPasswordHash);
      if (!valid) {
        throw new HttpError(401, 'INVALID_PASSWORD', 'Mot de passe incorrect');
      }
      const token = signSession({ role: 'admin' as const }, sessionSecret, SESSION_TTL_SECONDS, 'admin');
      res.cookie(ADMIN_SESSION_COOKIE, token, {
        httpOnly: true,
        secure: secureCookies,
        sameSite: 'lax',
        maxAge: SESSION_TTL_SECONDS * 1000,
      });
      res.json({ ok: true });
    })
  );

  router.post('/logout', (_req, res) => {
    res.clearCookie(ADMIN_SESSION_COOKIE, { secure: secureCookies });
    res.json({ ok: true });
  });

  return router;
}

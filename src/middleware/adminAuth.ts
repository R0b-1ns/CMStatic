import type { Request, Response, NextFunction } from 'express';
import { verifySession } from '../utils/jwt';

export const ADMIN_SESSION_COOKIE = 'cmstatic_admin_session';

export interface AdminSessionPayload {
  role: 'admin';
}

export function createAdminAuthMiddleware(sessionSecret: string) {
  return function adminAuth(req: Request, res: Response, next: NextFunction): void {
    const token = req.cookies?.[ADMIN_SESSION_COOKIE];
    if (!token) {
      res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Authentification admin requise' } });
      return;
    }
    const session = verifySession<AdminSessionPayload>(token, sessionSecret, 'admin');
    if (!session) {
      res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Session invalide ou expirée' } });
      return;
    }
    next();
  };
}

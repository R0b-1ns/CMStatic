import type { Request, Response, NextFunction } from 'express';
import { verifySession } from '../utils/jwt';

export const CLIENT_SESSION_COOKIE = 'cmstatic_client_session';

export interface ClientSessionPayload {
  slug: string;
  email: string;
}

export function createClientAuthMiddleware(sessionSecret: string) {
  return function clientAuth(req: Request, res: Response, next: NextFunction): void {
    const token = req.cookies?.[CLIENT_SESSION_COOKIE];
    if (!token) {
      res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Connexion requise' } });
      return;
    }
    const session = verifySession<ClientSessionPayload>(token, sessionSecret, 'client');
    if (!session) {
      res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Session invalide ou expirée' } });
      return;
    }
    if (session.slug !== req.params.slug) {
      res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Accès non autorisé à ce projet' } });
      return;
    }
    next();
  };
}

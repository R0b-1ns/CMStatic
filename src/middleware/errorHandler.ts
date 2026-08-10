// src/middleware/errorHandler.ts
import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { NetlifyApiError } from '../services/netlifyClient';
import { ResendApiError } from '../services/resendClient';

export class HttpError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
  }
}

export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>
): RequestHandler {
  return (req, res, next) => {
    fn(req, res, next).catch(next);
  };
}

function extractFrameworkStatus(err: unknown): number | null {
  if (typeof err !== 'object' || err === null) return null;
  const candidate = err as { status?: unknown; statusCode?: unknown };
  const status =
    typeof candidate.status === 'number'
      ? candidate.status
      : typeof candidate.statusCode === 'number'
        ? candidate.statusCode
        : null;
  if (status === null || status < 400 || status >= 500) return null;
  return status;
}

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message } });
    return;
  }
  if (err instanceof NetlifyApiError) {
    // Always 502, regardless of the status Netlify itself returned: a Netlify 401
    // must never become a CMStatic 401, or the future admin UI would treat it as
    // "your own admin session expired" and redirect to login over an unrelated
    // Netlify token problem. The detail stays in the message; `err.status` is
    // still available for logging/debugging.
    res.status(502).json({ error: { code: 'NETLIFY_ERROR', message: err.message } });
    return;
  }
  if (err instanceof ResendApiError) {
    res.status(502).json({ error: { code: 'RESEND_ERROR', message: err.message } });
    return;
  }
  const frameworkStatus = extractFrameworkStatus(err);
  if (frameworkStatus) {
    const message = err instanceof Error ? err.message : 'Requête invalide';
    res.status(frameworkStatus).json({ error: { code: 'BAD_REQUEST', message } });
    return;
  }
  const message = err instanceof Error ? err.message : 'Erreur inconnue';
  res.status(500).json({ error: { code: 'INTERNAL_ERROR', message } });
}

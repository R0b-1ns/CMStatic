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

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message } });
    return;
  }
  if (err instanceof NetlifyApiError) {
    res.status(err.status ?? 502).json({ error: { code: 'NETLIFY_ERROR', message: err.message } });
    return;
  }
  if (err instanceof ResendApiError) {
    res.status(502).json({ error: { code: 'RESEND_ERROR', message: err.message } });
    return;
  }
  const message = err instanceof Error ? err.message : 'Erreur inconnue';
  res.status(500).json({ error: { code: 'INTERNAL_ERROR', message } });
}

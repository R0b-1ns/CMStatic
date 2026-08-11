import rateLimit from 'express-rate-limit';
import type { RequestHandler } from 'express';
import { MAGIC_LINK_RATE_LIMIT_WINDOW_MS, MAGIC_LINK_RATE_LIMIT_MAX } from '../config/constants';

export function createMagicLinkRateLimiter(): RequestHandler {
  return rateLimit({
    windowMs: MAGIC_LINK_RATE_LIMIT_WINDOW_MS,
    max: MAGIC_LINK_RATE_LIMIT_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => {
      const slug = req.params.slug ?? '';
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      return `${slug}:${email}`;
    },
    handler: (_req, res) => {
      res
        .status(429)
        .json({ error: { code: 'RATE_LIMITED', message: 'Trop de tentatives, réessayez dans quelques minutes' } });
    },
  });
}

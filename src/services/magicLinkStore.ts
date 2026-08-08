import { randomBytes } from 'node:crypto';
import { MAGIC_LINK_TTL_MS } from '../config/constants';

interface MagicLinkEntry {
  slug: string;
  email: string;
  expiresAt: number;
}

// In-process, session-lifetime cache — deliberately not durable.
// A restart during the TTL window invalidates any pending link (accepted, see design spec).
const tokens = new Map<string, MagicLinkEntry>();

export function createToken(slug: string, email: string): string {
  const token = randomBytes(32).toString('hex');
  tokens.set(token, { slug, email, expiresAt: Date.now() + MAGIC_LINK_TTL_MS });
  return token;
}

export function consumeToken(token: string): { slug: string; email: string } | null {
  const entry = tokens.get(token);
  if (!entry) return null;
  tokens.delete(token);
  if (Date.now() > entry.expiresAt) return null;
  return { slug: entry.slug, email: entry.email };
}

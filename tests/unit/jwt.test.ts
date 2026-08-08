import { describe, it, expect } from 'vitest';
import { signSession, verifySession } from '../../src/utils/jwt';

describe('signSession / verifySession', () => {
  const secret = 'test-secret';

  it('round-trips a payload signed with the correct secret', () => {
    const token = signSession({ role: 'admin' }, secret, 3600);
    const result = verifySession<{ role: string }>(token, secret);
    expect(result?.role).toBe('admin');
  });

  it('returns null when verifying with the wrong secret', () => {
    const token = signSession({ role: 'admin' }, secret, 3600);
    expect(verifySession(token, 'wrong-secret')).toBeNull();
  });

  it('returns null for an already-expired token', () => {
    const token = signSession({ role: 'admin' }, secret, -1);
    expect(verifySession(token, secret)).toBeNull();
  });

  it('returns null for a garbage string that is not a valid JWT', () => {
    expect(verifySession('not-a-jwt', secret)).toBeNull();
  });
});

import { describe, it, expect } from 'vitest';
import { signSession, verifySession } from '../../src/utils/jwt';

describe('signSession / verifySession', () => {
  const secret = 'test-secret';

  it('round-trips a payload signed with the correct secret', () => {
    const token = signSession({ role: 'admin' }, secret, 3600, 'admin');
    const result = verifySession<{ role: string }>(token, secret, 'admin');
    expect(result?.role).toBe('admin');
  });

  it('returns null when verifying with the wrong secret', () => {
    const token = signSession({ role: 'admin' }, secret, 3600, 'admin');
    expect(verifySession(token, 'wrong-secret', 'admin')).toBeNull();
  });

  it('returns null for an already-expired token', () => {
    const token = signSession({ role: 'admin' }, secret, -1, 'admin');
    expect(verifySession(token, secret, 'admin')).toBeNull();
  });

  it('returns null for a garbage string that is not a valid JWT', () => {
    expect(verifySession('not-a-jwt', secret, 'admin')).toBeNull();
  });

  it('returns null when a client token is verified against expectedType admin', () => {
    const token = signSession({ role: 'client' }, secret, 3600, 'client');
    expect(verifySession(token, secret, 'admin')).toBeNull();
  });
});

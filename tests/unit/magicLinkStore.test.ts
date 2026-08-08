import { describe, it, expect, vi, afterEach } from 'vitest';
import { createToken, consumeToken } from '../../src/services/magicLinkStore';

describe('createToken / consumeToken', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('creates a token that can be consumed exactly once', () => {
    const token = createToken('le-basilic', 'client@lebasilic.fr');
    expect(consumeToken(token)).toEqual({ slug: 'le-basilic', email: 'client@lebasilic.fr' });
    expect(consumeToken(token)).toBeNull();
  });

  it('returns null for a token that was never issued', () => {
    expect(consumeToken('unknown-token')).toBeNull();
  });

  it('returns null when consuming a token after its TTL has elapsed', () => {
    vi.useFakeTimers();
    const token = createToken('le-basilic', 'client@lebasilic.fr');
    vi.advanceTimersByTime(16 * 60 * 1000);
    expect(consumeToken(token)).toBeNull();
  });

  it('generates a different token on every call', () => {
    const a = createToken('le-basilic', 'client@lebasilic.fr');
    const b = createToken('le-basilic', 'client@lebasilic.fr');
    expect(a).not.toBe(b);
  });
});

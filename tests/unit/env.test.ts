import { describe, it, expect } from 'vitest';
import { loadEnv } from '../../src/config/env';

const validEnv = {
  SESSION_SECRET: 'secret',
  ADMIN_PASSWORD_HASH: '$2b$12$hash',
  NETLIFY_API_TOKEN: 'nf-token',
  RESEND_API_KEY: 'rs-key',
  RESEND_FROM_EMAIL: 'no-reply@example.com',
  PORT: '4000',
};

describe('loadEnv', () => {
  it('returns a fully parsed config when every required var is present', () => {
    expect(loadEnv(validEnv)).toEqual({
      sessionSecret: 'secret',
      adminPasswordHash: '$2b$12$hash',
      netlifyApiToken: 'nf-token',
      resendApiKey: 'rs-key',
      resendFromEmail: 'no-reply@example.com',
      port: 4000,
    });
  });

  it('defaults PORT to 3000 when not set', () => {
    const { PORT, ...rest } = validEnv;
    expect(loadEnv(rest).port).toBe(3000);
  });

  it('throws a clear error listing every missing required variable', () => {
    expect(() => loadEnv({ SESSION_SECRET: 'secret' })).toThrow(/ADMIN_PASSWORD_HASH/);
  });

  it('throws when PORT is not a valid number', () => {
    expect(() => loadEnv({ ...validEnv, PORT: 'not-a-number' })).toThrow(/PORT/);
  });
});

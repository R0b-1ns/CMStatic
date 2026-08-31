import { describe, it, expect } from 'vitest';
import { loadEnv } from '../../src/config/env';

const validEnv = {
  SESSION_SECRET: 'secret',
  ADMIN_PASSWORD_HASH: '$2b$12$hash',
  NETLIFY_API_TOKEN: 'nf-token',
  RESEND_API_KEY: 'rs-key',
  RESEND_FROM_EMAIL: 'no-reply@example.com',
  PUBLIC_BASE_URL: 'http://localhost:3000',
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
      publicBaseUrl: 'http://localhost:3000',
      secureCookies: false,
      anthropicApiKey: '',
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

  it('throws a clear error naming PUBLIC_BASE_URL specifically when only it is missing', () => {
    const { PUBLIC_BASE_URL, ...rest } = validEnv;
    expect(() => loadEnv(rest)).toThrow(/PUBLIC_BASE_URL/);
  });

  it('strips a trailing slash from PUBLIC_BASE_URL so magic-link URLs have no double slash', () => {
    expect(loadEnv({ ...validEnv, PUBLIC_BASE_URL: 'http://localhost:3000/' }).publicBaseUrl).toBe(
      'http://localhost:3000'
    );
  });

  it('defaults secureCookies to false when SECURE_COOKIES is not set', () => {
    expect(loadEnv(validEnv).secureCookies).toBe(false);
  });

  it('sets secureCookies to true only for the exact string "true"', () => {
    expect(loadEnv({ ...validEnv, SECURE_COOKIES: 'true' }).secureCookies).toBe(true);
    expect(loadEnv({ ...validEnv, SECURE_COOKIES: 'TRUE' }).secureCookies).toBe(false);
    expect(loadEnv({ ...validEnv, SECURE_COOKIES: '1' }).secureCookies).toBe(false);
    expect(loadEnv({ ...validEnv, SECURE_COOKIES: 'yes' }).secureCookies).toBe(false);
  });

  it('does not require SECURE_COOKIES to be present at all', () => {
    expect(() => loadEnv(validEnv)).not.toThrow();
  });

  it('throws when PORT is not a valid number', () => {
    expect(() => loadEnv({ ...validEnv, PORT: 'not-a-number' })).toThrow(/PORT/);
  });

  it('defaults anthropicApiKey to an empty string when ANTHROPIC_API_KEY is not set', () => {
    expect(loadEnv(validEnv).anthropicApiKey).toBe('');
  });

  it('reads ANTHROPIC_API_KEY when present, without requiring it', () => {
    expect(loadEnv({ ...validEnv, ANTHROPIC_API_KEY: 'sk-ant-test' }).anthropicApiKey).toBe('sk-ant-test');
  });
});

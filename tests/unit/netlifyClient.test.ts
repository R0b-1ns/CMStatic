// tests/unit/netlifyClient.test.ts
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createSite, deploySite, NetlifyApiError } from '../../src/services/netlifyClient';

describe('createSite', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('creates a site and returns its id, name, and url', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ id: 'site-123', name: 'le-basilic', ssl_url: 'https://le-basilic.netlify.app' }),
        { status: 200 }
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await createSite('le-basilic', 'fake-token');

    expect(result).toEqual({ siteId: 'site-123', siteName: 'le-basilic', url: 'https://le-basilic.netlify.app' });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.netlify.com/api/v1/sites',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ Authorization: 'Bearer fake-token' }),
      })
    );
  });

  it('throws a NetlifyApiError carrying the HTTP status when Netlify rejects the request', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('Invalid access token', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(createSite('le-basilic', 'bad-token')).rejects.toMatchObject({
      name: 'NetlifyApiError',
      status: 401,
    });
  });
});

describe('deploySite', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('deploys a zip buffer and returns the deploy id, state, and url', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ id: 'deploy-456', state: 'building', deploy_ssl_url: 'https://deploy-456--le-basilic.netlify.app' }),
        { status: 200 }
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await deploySite('site-123', Buffer.from('fake zip content'), 'fake-token');

    expect(result).toEqual({
      deployId: 'deploy-456',
      state: 'building',
      deployUrl: 'https://deploy-456--le-basilic.netlify.app',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.netlify.com/api/v1/sites/site-123/deploys',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ Authorization: 'Bearer fake-token', 'Content-Type': 'application/zip' }),
      })
    );
  });

  it('throws a NetlifyApiError when the site is not found', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('Site not found', { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(deploySite('missing-site', Buffer.from('x'), 'fake-token')).rejects.toMatchObject({
      name: 'NetlifyApiError',
      status: 404,
    });
  });
});

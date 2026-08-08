// tests/unit/netlifyClient.test.ts
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createSite, NetlifyApiError } from '../../src/services/netlifyClient';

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

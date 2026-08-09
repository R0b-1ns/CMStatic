const NETLIFY_API_BASE = 'https://api.netlify.com/api/v1';

export class NetlifyApiError extends Error {
  status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = 'NetlifyApiError';
    this.status = status;
  }
}

export interface NetlifySiteInfo {
  siteId: string;
  siteName: string;
  url: string;
}

async function readErrorBody(res: Response): Promise<string> {
  try {
    return await res.text();
  } catch {
    return '';
  }
}

async function netlifyFetch(url: string, init: RequestInit, opName: string): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch (err) {
    throw new NetlifyApiError(`Netlify ${opName} unreachable: ${(err as Error).message}`);
  }
  if (!res.ok) {
    throw new NetlifyApiError(`Netlify ${opName} failed (${res.status}): ${await readErrorBody(res)}`, res.status);
  }
  return res;
}

async function parseJson(res: Response, opName: string): Promise<unknown> {
  try {
    return await res.json();
  } catch (err) {
    throw new NetlifyApiError(`Netlify ${opName} returned an invalid response: ${(err as Error).message}`);
  }
}

export async function createSite(name: string, apiToken: string): Promise<NetlifySiteInfo> {
  const res = await netlifyFetch(
    `${NETLIFY_API_BASE}/sites`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name }),
    },
    'createSite'
  );

  const data = (await parseJson(res, 'createSite')) as { id?: string; name?: string; ssl_url?: string; url?: string };
  const url = data.ssl_url ?? data.url;
  if (!data.id || !data.name || !url) {
    throw new NetlifyApiError('Netlify createSite returned an unexpected response shape');
  }
  return { siteId: data.id, siteName: data.name, url };
}

export interface NetlifyDeployResult {
  deployId: string;
  /** Netlify's deploy processing state right after upload (e.g. "uploading", "processing") — NOT a guarantee the site is live yet. */
  state: string;
  deployUrl: string;
}

export async function deploySite(siteId: string, zipBuffer: Buffer, apiToken: string): Promise<NetlifyDeployResult> {
  const res = await netlifyFetch(
    `${NETLIFY_API_BASE}/sites/${siteId}/deploys`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiToken}`,
        'Content-Type': 'application/zip',
      },
      body: zipBuffer,
    },
    'deploy'
  );

  const data = (await parseJson(res, 'deploy')) as { id?: string; state?: string; deploy_ssl_url?: string; deploy_url?: string };
  const deployUrl = data.deploy_ssl_url ?? data.deploy_url;
  if (!data.id || !data.state || !deployUrl) {
    throw new NetlifyApiError('Netlify deploy returned an unexpected response shape');
  }
  return { deployId: data.id, state: data.state, deployUrl };
}

// src/services/netlifyClient.ts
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

export async function createSite(name: string, apiToken: string): Promise<NetlifySiteInfo> {
  const res = await fetch(`${NETLIFY_API_BASE}/sites`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ name }),
  });

  if (!res.ok) {
    throw new NetlifyApiError(`Netlify createSite failed (${res.status}): ${await readErrorBody(res)}`, res.status);
  }

  const data = (await res.json()) as { id: string; name: string; ssl_url?: string; url: string };
  return { siteId: data.id, siteName: data.name, url: data.ssl_url ?? data.url };
}

export interface NetlifyDeployResult {
  deployId: string;
  state: string;
  deployUrl: string;
}

export async function deploySite(siteId: string, zipBuffer: Buffer, apiToken: string): Promise<NetlifyDeployResult> {
  const res = await fetch(`${NETLIFY_API_BASE}/sites/${siteId}/deploys`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiToken}`,
      'Content-Type': 'application/zip',
    },
    body: zipBuffer,
  });

  if (!res.ok) {
    throw new NetlifyApiError(`Netlify deploy failed (${res.status}): ${await readErrorBody(res)}`, res.status);
  }

  const data = (await res.json()) as { id: string; state: string; deploy_ssl_url?: string; deploy_url: string };
  return { deployId: data.id, state: data.state, deployUrl: data.deploy_ssl_url ?? data.deploy_url };
}

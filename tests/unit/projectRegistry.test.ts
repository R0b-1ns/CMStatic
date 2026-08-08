import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { readRegistry, upsertProjectSummary, removeProjectSummary } from '../../src/services/projectRegistry';
import type { ProjectConfig } from '../../src/types/project';

let registryPath: string;

beforeEach(async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-registry-'));
  registryPath = path.join(dir, 'projects.json');
});

afterEach(async () => {
  await fs.rm(path.dirname(registryPath), { recursive: true, force: true });
});

const config: ProjectConfig = {
  name: 'Le Basilic',
  slug: 'le-basilic',
  createdAt: '2026-06-01T10:00:00.000Z',
  languages: ['fr', 'en'],
  defaultLanguage: 'fr',
  authorizedEmails: [],
  netlify: { siteId: 'abc', siteName: 'le-basilic', url: 'https://le-basilic.netlify.app' },
  lastPublishedAt: null,
};

describe('readRegistry', () => {
  it('returns an empty project list when the file does not exist yet', async () => {
    const registry = await readRegistry(registryPath);
    expect(registry).toEqual({ projects: [] });
  });
});

describe('upsertProjectSummary', () => {
  it('adds a new project summary derived from the config', async () => {
    await upsertProjectSummary(registryPath, config);
    const registry = await readRegistry(registryPath);
    expect(registry.projects).toEqual([
      {
        slug: 'le-basilic',
        name: 'Le Basilic',
        languages: ['fr', 'en'],
        createdAt: '2026-06-01T10:00:00.000Z',
        lastPublishedAt: null,
        liveUrl: 'https://le-basilic.netlify.app',
      },
    ]);
  });

  it('updates an existing summary instead of duplicating it', async () => {
    await upsertProjectSummary(registryPath, config);
    await upsertProjectSummary(registryPath, { ...config, name: 'Le Basilic Renamed' });
    const registry = await readRegistry(registryPath);
    expect(registry.projects).toHaveLength(1);
    expect(registry.projects[0].name).toBe('Le Basilic Renamed');
  });
});

describe('removeProjectSummary', () => {
  it('removes a project by slug', async () => {
    await upsertProjectSummary(registryPath, config);
    await removeProjectSummary(registryPath, 'le-basilic');
    const registry = await readRegistry(registryPath);
    expect(registry.projects).toEqual([]);
  });
});

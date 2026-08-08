import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { readConfig, writeConfig, readContent, writeContent, projectExists } from '../../src/services/projectStore';
import type { ProjectConfig } from '../../src/types/project';

let projectsRoot: string;

beforeEach(async () => {
  projectsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-projects-'));
});

afterEach(async () => {
  await fs.rm(projectsRoot, { recursive: true, force: true });
});

const sampleConfig: ProjectConfig = {
  name: 'Le Basilic',
  slug: 'le-basilic',
  createdAt: '2026-06-01T10:00:00.000Z',
  languages: ['fr', 'en'],
  defaultLanguage: 'fr',
  authorizedEmails: ['client@lebasilic.fr'],
  netlify: null,
  lastPublishedAt: null,
};

describe('writeConfig / readConfig', () => {
  it('round-trips a project config', async () => {
    await writeConfig('le-basilic', sampleConfig, projectsRoot);
    const result = await readConfig('le-basilic', projectsRoot);
    expect(result).toEqual(sampleConfig);
  });
});

describe('writeContent / readContent', () => {
  it('round-trips a content map', async () => {
    const content = { 'hero.title': { fr: 'Bienvenue' } };
    await writeContent('le-basilic', content, projectsRoot);
    const result = await readContent('le-basilic', projectsRoot);
    expect(result).toEqual(content);
  });
});

describe('projectExists', () => {
  it('returns false for an unknown slug and true after config is written', async () => {
    expect(await projectExists('le-basilic', projectsRoot)).toBe(false);
    await writeConfig('le-basilic', sampleConfig, projectsRoot);
    expect(await projectExists('le-basilic', projectsRoot)).toBe(true);
  });
});

// tests/unit/publishService.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { publishProject } from '../../src/services/publishService';
import { writeConfig, writeContent, getProjectDir } from '../../src/services/projectStore';
import { listHistory } from '../../src/services/historyService';
import type { ProjectConfig } from '../../src/types/project';

vi.mock('../../src/services/netlifyClient', () => ({
  deploySite: vi.fn(),
}));
import { deploySite } from '../../src/services/netlifyClient';

let projectsRoot: string;

beforeEach(async () => {
  projectsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-publish-'));
  vi.mocked(deploySite).mockReset();
});

afterEach(async () => {
  await fs.rm(projectsRoot, { recursive: true, force: true });
});

const baseConfig: ProjectConfig = {
  name: 'Le Basilic',
  slug: 'le-basilic',
  createdAt: '2026-06-01T10:00:00.000Z',
  languages: ['fr'],
  defaultLanguage: 'fr',
  authorizedEmails: ['client@lebasilic.fr'],
  netlify: { siteId: 'site-1', siteName: 'le-basilic', url: 'https://le-basilic.netlify.app' },
  lastPublishedAt: null,
};

describe('publishProject', () => {
  it('snapshots the current content to history, regenerates dist/, deploys, and updates lastPublishedAt', async () => {
    await writeConfig('le-basilic', baseConfig, projectsRoot);
    await writeContent('le-basilic', { 'hero.title': { fr: 'Bienvenue' } }, projectsRoot);
    const projectDir = getProjectDir('le-basilic', projectsRoot);
    const sourceDir = path.join(projectDir, 'source');
    await fs.mkdir(sourceDir, { recursive: true });
    await fs.writeFile(path.join(sourceDir, 'index.html'), '<h1 data-edit="hero.title">x</h1>', 'utf-8');

    vi.mocked(deploySite).mockResolvedValue({ deployId: 'd1', state: 'uploading', deployUrl: 'https://x.netlify.app' });

    const updated = await publishProject('le-basilic', projectsRoot, 'fake-token');

    expect(updated.lastPublishedAt).not.toBeNull();
    expect(vi.mocked(deploySite)).toHaveBeenCalledWith('site-1', expect.any(Buffer), 'fake-token');

    const distHtml = await fs.readFile(path.join(projectDir, 'dist', 'index.html'), 'utf-8');
    expect(distHtml).toContain('Bienvenue');
    expect(distHtml).not.toContain('data-edit');

    const history = await listHistory(projectDir);
    expect(history).toHaveLength(1);
  });

  it('throws when the project has no associated Netlify site', async () => {
    const config = { ...baseConfig, netlify: null };
    await writeConfig('le-basilic', config, projectsRoot);
    await writeContent('le-basilic', { 'hero.title': { fr: 'Bienvenue' } }, projectsRoot);
    const sourceDir = path.join(getProjectDir('le-basilic', projectsRoot), 'source');
    await fs.mkdir(sourceDir, { recursive: true });

    await expect(publishProject('le-basilic', projectsRoot, 'fake-token')).rejects.toThrow(/site Netlify/);
  });

  it('does not snapshot history when the project has no Netlify site, so repeated failed publishes cannot evict rollbacks', async () => {
    const config = { ...baseConfig, netlify: null };
    await writeConfig('le-basilic', config, projectsRoot);
    await writeContent('le-basilic', { 'hero.title': { fr: 'Bienvenue' } }, projectsRoot);
    const projectDir = getProjectDir('le-basilic', projectsRoot);
    await fs.mkdir(path.join(projectDir, 'source'), { recursive: true });

    for (let i = 0; i < 3; i += 1) {
      await expect(publishProject('le-basilic', projectsRoot, 'fake-token')).rejects.toThrow(/site Netlify/);
    }

    expect(await listHistory(projectDir)).toHaveLength(0);
  });

  it('copies client-uploaded assets into dist/assets so published pages resolve /assets/... URLs', async () => {
    await writeConfig('le-basilic', baseConfig, projectsRoot);
    await writeContent(
      'le-basilic',
      { 'hero.image': { shared: '/assets/shared/hero-image-123-abcdef.png' } },
      projectsRoot
    );
    const projectDir = getProjectDir('le-basilic', projectsRoot);
    const sourceDir = path.join(projectDir, 'source');
    await fs.mkdir(sourceDir, { recursive: true });
    await fs.writeFile(path.join(sourceDir, 'index.html'), '<img data-edit-img="hero.image" src="x.png">', 'utf-8');
    // Mirrors exactly what the images route leaves behind on disk.
    const uploadedDir = path.join(projectDir, 'assets', 'shared');
    await fs.mkdir(uploadedDir, { recursive: true });
    await fs.writeFile(path.join(uploadedDir, 'hero-image-123-abcdef.png'), Buffer.from('fake-png-bytes'));

    vi.mocked(deploySite).mockResolvedValue({ deployId: 'd1', state: 'uploading', deployUrl: 'https://x.netlify.app' });

    await publishProject('le-basilic', projectsRoot, 'fake-token');

    const copied = path.join(projectDir, 'dist', 'assets', 'shared', 'hero-image-123-abcdef.png');
    await expect(fs.access(copied)).resolves.toBeUndefined();

    const distHtml = await fs.readFile(path.join(projectDir, 'dist', 'index.html'), 'utf-8');
    expect(distHtml).toContain('src="/assets/shared/hero-image-123-abcdef.png"');
  });

  it('does not create a new history snapshot when republishing unchanged content', async () => {
    await writeConfig('le-basilic', baseConfig, projectsRoot);
    await writeContent('le-basilic', { 'hero.title': { fr: 'Bienvenue' } }, projectsRoot);
    const projectDir = getProjectDir('le-basilic', projectsRoot);
    const sourceDir = path.join(projectDir, 'source');
    await fs.mkdir(sourceDir, { recursive: true });
    await fs.writeFile(path.join(sourceDir, 'index.html'), '<h1 data-edit="hero.title">x</h1>', 'utf-8');

    vi.mocked(deploySite).mockResolvedValue({ deployId: 'd1', state: 'uploading', deployUrl: 'https://x.netlify.app' });

    await publishProject('le-basilic', projectsRoot, 'fake-token');
    await publishProject('le-basilic', projectsRoot, 'fake-token');
    await publishProject('le-basilic', projectsRoot, 'fake-token');

    const history = await listHistory(projectDir);
    expect(history).toHaveLength(1);
  });

  it('publishes a project that has never had an image uploaded (no assets dir) without throwing', async () => {
    await writeConfig('le-basilic', baseConfig, projectsRoot);
    await writeContent('le-basilic', { 'hero.title': { fr: 'Bienvenue' } }, projectsRoot);
    const projectDir = getProjectDir('le-basilic', projectsRoot);
    await fs.mkdir(path.join(projectDir, 'source'), { recursive: true });
    await fs.writeFile(path.join(projectDir, 'source', 'index.html'), '<h1 data-edit="hero.title">x</h1>', 'utf-8');

    vi.mocked(deploySite).mockResolvedValue({ deployId: 'd1', state: 'uploading', deployUrl: 'https://x.netlify.app' });

    await expect(publishProject('le-basilic', projectsRoot, 'fake-token')).resolves.toBeDefined();
    await expect(fs.access(path.join(projectDir, 'dist', 'assets'))).rejects.toThrow();
  });
});

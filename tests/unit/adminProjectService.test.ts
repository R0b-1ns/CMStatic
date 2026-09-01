import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomBytes } from 'node:crypto';
import AdmZip from 'adm-zip';
import {
  scanUploadedZip,
  createProject,
  deleteProject,
  exportProject,
  rollbackProject,
  walkHtmlFiles,
  assertSafeStagingId,
  rescanStagingDir,
} from '../../src/services/adminProjectService';
import { readConfig, readContent, writeConfig, writeContent, getProjectDir, projectExists } from '../../src/services/projectStore';
import { readRegistry, upsertProjectSummary } from '../../src/services/projectRegistry';
import { snapshotContent, listHistory } from '../../src/services/historyService';
import { HttpError } from '../../src/middleware/errorHandler';
import type { ProjectConfig } from '../../src/types/project';

vi.mock('../../src/services/netlifyClient', () => ({
  createSite: vi.fn(),
  deploySite: vi.fn(),
}));
import { createSite, deploySite } from '../../src/services/netlifyClient';

let stagingRoot: string;

beforeEach(async () => {
  stagingRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-staging-'));
});

afterEach(async () => {
  await fs.rm(stagingRoot, { recursive: true, force: true });
});

describe('scanUploadedZip', () => {
  it('extracts the zip to a staging directory and scans every HTML file', async () => {
    const zip = new AdmZip();
    zip.addFile('index.html', Buffer.from('<html><body><h1 data-edit="hero.title">Bienvenue</h1></body></html>'));
    zip.addFile('about.html', Buffer.from('<html><body><p data-edit="about.text">Qui sommes-nous</p></body></html>'));
    const zipBuffer = zip.toBuffer();

    const result = await scanUploadedZip(zipBuffer, 'fr', stagingRoot);

    expect(result.stagingId).toMatch(/^[0-9a-f]{32}$/);
    expect(result.textKeys.sort()).toEqual(['about.text', 'hero.title']);
    expect(result.content['hero.title']).toEqual({ fr: 'Bienvenue' });
    expect(result.content['about.text']).toEqual({ fr: 'Qui sommes-nous' });

    const extractedFile = await fs.readFile(path.join(stagingRoot, result.stagingId, 'index.html'), 'utf-8');
    expect(extractedFile).toContain('data-edit="hero.title"');
  });

  it('tags and seeds a state-bound {{ key }} from a DCLogic component during scan', async () => {
    const zip = new AdmZip();
    zip.addFile(
      'index.html',
      Buffer.from(`<html><body>
      <button>{{ shareLabel }}</button>
      <script type="text/x-dc">
class Component extends DCLogic {
  state = { shareLabel: 'Share this card' };
  renderVals() {
    return { shareLabel: this.state.shareLabel };
  }
}
      </script>
    </body></html>`)
    );
    const zipBuffer = zip.toBuffer();

    const result = await scanUploadedZip(zipBuffer, 'fr', stagingRoot);

    expect(result.textKeys).toContain('dynamic.share-label');
    expect(result.content['dynamic.share-label']).toEqual({ fr: 'Share this card' });

    const extractedFile = await fs.readFile(path.join(stagingRoot, result.stagingId, 'index.html'), 'utf-8');
    expect(extractedFile).toContain('data-edit="dynamic.share-label"');
    expect(extractedFile).toContain('data-edit-state="shareLabel"');
  });

  it('leaves an HTML file with no state-bound text byte-identical to what was uploaded', async () => {
    // Deliberately non-normalized markup: uppercase tag, unquoted attribute,
    // unclosed <p>. A cheerio round-trip would rewrite all of these.
    const original = '<html><body><DIV CLASS=x>Bonjour<p data-edit="t">Salut</body></html>';
    const zip = new AdmZip();
    zip.addFile('index.html', Buffer.from(original));

    const result = await scanUploadedZip(zip.toBuffer(), 'fr', stagingRoot);

    const extractedFile = await fs.readFile(path.join(stagingRoot, result.stagingId, 'index.html'), 'utf-8');
    expect(extractedFile).toBe(original);
  });

  it('merges keys across multiple HTML files without duplicating key names', async () => {
    const zip = new AdmZip();
    zip.addFile('a.html', Buffer.from('<img data-edit-img="logo" src="logo.png" />'));
    zip.addFile('sub/b.html', Buffer.from('<img data-edit-img="logo" src="logo.png" />'));
    const zipBuffer = zip.toBuffer();

    const result = await scanUploadedZip(zipBuffer, 'fr', stagingRoot);

    expect(result.imageKeys).toEqual(['logo']);
  });

  it('rejects a non-zip buffer with a clear error and leaves no orphaned staging directory', async () => {
    await expect(scanUploadedZip(Buffer.from('not a zip file'), 'fr', stagingRoot)).rejects.toThrow(/invalide/);

    const remaining = await fs.readdir(stagingRoot);
    expect(remaining).toEqual([]);
  });
});

describe('walkHtmlFiles', () => {
  it('returns relative paths of every .html file, recursing into subdirectories', async () => {
    await fs.mkdir(path.join(stagingRoot, 'sub'), { recursive: true });
    await fs.writeFile(path.join(stagingRoot, 'index.html'), '<h1></h1>', 'utf-8');
    await fs.writeFile(path.join(stagingRoot, 'sub', 'about.html'), '<p></p>', 'utf-8');
    await fs.writeFile(path.join(stagingRoot, 'styles.css'), 'body {}', 'utf-8');

    const files = await walkHtmlFiles(stagingRoot);

    expect(files.sort()).toEqual(['index.html', path.join('sub', 'about.html')].sort());
  });
});

describe('assertSafeStagingId', () => {
  it('does not throw for a valid 32-hex-char id', () => {
    expect(() => assertSafeStagingId(randomBytes(16).toString('hex'))).not.toThrow();
  });

  it('throws HttpError for a path-traversal attempt', () => {
    let caught: unknown;
    try {
      assertSafeStagingId('../../../etc');
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(HttpError);
  });
});

describe('rescanStagingDir', () => {
  it('merges keys across every HTML file in the staging dir', async () => {
    await fs.writeFile(
      path.join(stagingRoot, 'index.html'),
      '<h1 data-edit="hero.title">Bienvenue</h1>',
      'utf-8'
    );
    await fs.mkdir(path.join(stagingRoot, 'sub'), { recursive: true });
    await fs.writeFile(
      path.join(stagingRoot, 'sub', 'about.html'),
      '<p data-edit="about.text">Qui sommes-nous</p>',
      'utf-8'
    );

    const result = await rescanStagingDir(stagingRoot, 'fr');

    expect(result.textKeys.sort()).toEqual(['about.text', 'hero.title']);
    expect(result.content['hero.title']).toEqual({ fr: 'Bienvenue' });
    expect(result.content['about.text']).toEqual({ fr: 'Qui sommes-nous' });
  });
});

describe('createProject', () => {
  let projectsRoot: string;
  let registryPath: string;
  let stagingParent: string;

  beforeEach(async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-create-'));
    projectsRoot = path.join(root, 'projects');
    await fs.mkdir(projectsRoot, { recursive: true });
    registryPath = path.join(root, 'projects.json');
    stagingParent = path.join(root, 'staging');
    await fs.mkdir(stagingParent, { recursive: true });
    vi.mocked(createSite).mockReset();
    vi.mocked(deploySite).mockReset();
    vi.mocked(deploySite).mockResolvedValue({
      deployId: 'deploy-1',
      state: 'uploading',
      deployUrl: 'https://le-basilic.netlify.app',
    });
  });

  afterEach(async () => {
    await fs.rm(path.dirname(projectsRoot), { recursive: true, force: true });
  });

  it('moves the staged source, creates the Netlify site, and persists config/content/registry', async () => {
    const stagingId = randomBytes(16).toString('hex');
    await fs.mkdir(path.join(stagingParent, stagingId), { recursive: true });
    await fs.writeFile(
      path.join(stagingParent, stagingId, 'index.html'),
      '<h1 data-edit="hero.title">Bienvenue</h1>',
      'utf-8'
    );

    vi.mocked(createSite).mockResolvedValue({
      siteId: 'site-1',
      siteName: 'le-basilic',
      url: 'https://le-basilic.netlify.app',
    });

    const content = { 'hero.title': { fr: 'Bienvenue' } };

    const config = await createProject({
      stagingId,
      stagingRoot: stagingParent,
      projectsRoot,
      registryPath,
      name: 'Le Basilic',
      languages: ['fr'],
      defaultLanguage: 'fr',
      authorizedEmails: ['client@lebasilic.fr'],
      content,
      netlifyApiToken: 'fake-token',
    });

    expect(config.slug).toBe('le-basilic');
    expect(config.netlify).toEqual({ siteId: 'site-1', siteName: 'le-basilic', url: 'https://le-basilic.netlify.app' });

    expect(await readConfig('le-basilic', projectsRoot)).toEqual(config);
    expect(await readContent('le-basilic', projectsRoot)).toEqual(content);

    const registry = await readRegistry(registryPath);
    expect(registry.projects.map((p) => p.slug)).toEqual(['le-basilic']);

    const movedFile = await fs.readFile(
      path.join(projectsRoot, 'le-basilic', 'source', 'index.html'),
      'utf-8'
    );
    expect(movedFile).toContain('data-edit="hero.title"');

    expect(config.lastPublishedAt).not.toBeNull();
    expect(vi.mocked(deploySite)).toHaveBeenCalledWith('site-1', expect.any(Buffer), 'fake-token');

    const distHtml = await fs.readFile(path.join(projectsRoot, 'le-basilic', 'dist', 'index.html'), 'utf-8');
    expect(distHtml).toContain('Bienvenue');
    expect(distHtml).not.toContain('data-edit');

    await expect(fs.access(path.join(stagingParent, stagingId))).rejects.toThrow();
  });

  it('throws when a project with the same slug already exists', async () => {
    vi.mocked(createSite).mockResolvedValue({
      siteId: 'site-1',
      siteName: 'le-basilic',
      url: 'https://le-basilic.netlify.app',
    });

    const makeStaging = async (id: string) => {
      await fs.mkdir(path.join(stagingParent, id), { recursive: true });
      await fs.writeFile(path.join(stagingParent, id, 'index.html'), '<h1>x</h1>', 'utf-8');
    };

    const stagingId1 = randomBytes(16).toString('hex');
    await makeStaging(stagingId1);
    await createProject({
      stagingId: stagingId1,
      stagingRoot: stagingParent,
      projectsRoot,
      registryPath,
      name: 'Le Basilic',
      languages: ['fr'],
      defaultLanguage: 'fr',
      authorizedEmails: [],
      content: {},
      netlifyApiToken: 'fake-token',
    });

    const stagingId2 = randomBytes(16).toString('hex');
    await makeStaging(stagingId2);
    await expect(
      createProject({
        stagingId: stagingId2,
        stagingRoot: stagingParent,
        projectsRoot,
        registryPath,
        name: 'Le Basilic',
        languages: ['fr'],
        defaultLanguage: 'fr',
        authorizedEmails: [],
        content: {},
        netlifyApiToken: 'fake-token',
      })
    ).rejects.toThrow(/existe déjà/);
  });

  it('rejects a stagingId that is not a bare 32-hex-char id (path traversal attempt)', async () => {
    let caught: unknown;
    try {
      await createProject({
        stagingId: '../../../etc',
        stagingRoot: stagingParent,
        projectsRoot,
        registryPath,
        name: 'Le Basilic',
        languages: ['fr'],
        defaultLanguage: 'fr',
        authorizedEmails: [],
        content: {},
        netlifyApiToken: 'fake-token',
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(HttpError);
    expect((caught as HttpError).message).toMatch(/invalide/);

    // Nothing outside stagingRoot/projectsRoot should have been touched: no project was created.
    expect(await projectExists('le-basilic', projectsRoot)).toBe(false);
    expect(vi.mocked(createSite)).not.toHaveBeenCalled();
  });

  it('rejects a name that slugifies to an empty string', async () => {
    let caught: unknown;
    try {
      await createProject({
        stagingId: randomBytes(16).toString('hex'),
        stagingRoot: stagingParent,
        projectsRoot,
        registryPath,
        name: '???',
        languages: ['fr'],
        defaultLanguage: 'fr',
        authorizedEmails: [],
        content: {},
        netlifyApiToken: 'fake-token',
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(HttpError);
    expect((caught as HttpError).code).toBe('INVALID_NAME');
    expect(vi.mocked(createSite)).not.toHaveBeenCalled();
  });

  it('creates the project successfully even when the initial deploy fails, leaving lastPublishedAt null', async () => {
    const stagingId = randomBytes(16).toString('hex');
    await fs.mkdir(path.join(stagingParent, stagingId), { recursive: true });
    await fs.writeFile(
      path.join(stagingParent, stagingId, 'index.html'),
      '<h1 data-edit="hero.title">Bienvenue</h1>',
      'utf-8'
    );

    vi.mocked(createSite).mockResolvedValue({
      siteId: 'site-1',
      siteName: 'le-basilic',
      url: 'https://le-basilic.netlify.app',
    });
    vi.mocked(deploySite).mockRejectedValueOnce(new Error('Netlify unavailable'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const config = await createProject({
      stagingId,
      stagingRoot: stagingParent,
      projectsRoot,
      registryPath,
      name: 'Le Basilic',
      languages: ['fr'],
      defaultLanguage: 'fr',
      authorizedEmails: [],
      content: { 'hero.title': { fr: 'Bienvenue' } },
      netlifyApiToken: 'fake-token',
    });

    expect(config.lastPublishedAt).toBeNull();
    expect(config.netlify).toEqual({
      siteId: 'site-1',
      siteName: 'le-basilic',
      url: 'https://le-basilic.netlify.app',
    });
    expect(await projectExists('le-basilic', projectsRoot)).toBe(true);
    expect(warnSpy).toHaveBeenCalled();

    warnSpy.mockRestore();
  });

  it('leaves no phantom project directory at the final location if createSite fails mid-creation, and preserves the staged upload', async () => {
    const stagingId = randomBytes(16).toString('hex');
    await fs.mkdir(path.join(stagingParent, stagingId), { recursive: true });
    await fs.writeFile(path.join(stagingParent, stagingId, 'index.html'), '<h1>x</h1>', 'utf-8');

    vi.mocked(createSite).mockRejectedValue(new Error('network down'));

    await expect(
      createProject({
        stagingId,
        stagingRoot: stagingParent,
        projectsRoot,
        registryPath,
        name: 'Le Basilic',
        languages: ['fr'],
        defaultLanguage: 'fr',
        authorizedEmails: [],
        content: {},
        netlifyApiToken: 'fake-token',
      })
    ).rejects.toThrow('network down');

    expect(await projectExists('le-basilic', projectsRoot)).toBe(false);

    // The original staged upload must survive a createSite failure so the admin
    // doesn't have to re-upload and re-scan the whole zip from scratch.
    expect(await fs.readdir(path.join(stagingParent, stagingId))).toContain('index.html');
  });
});

describe('deleteProject', () => {
  let projectsRoot: string;
  let registryPath: string;

  beforeEach(async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-delete-'));
    projectsRoot = path.join(root, 'projects');
    await fs.mkdir(projectsRoot, { recursive: true });
    registryPath = path.join(root, 'projects.json');
  });

  afterEach(async () => {
    await fs.rm(path.dirname(projectsRoot), { recursive: true, force: true });
  });

  it('removes the project directory and its registry entry', async () => {
    const config: ProjectConfig = {
      name: 'Le Basilic',
      slug: 'le-basilic',
      createdAt: '2026-06-01T10:00:00.000Z',
      languages: ['fr'],
      defaultLanguage: 'fr',
      authorizedEmails: [],
      netlify: null,
      lastPublishedAt: null,
    };
    await writeConfig('le-basilic', config, projectsRoot);
    await upsertProjectSummary(registryPath, config);

    await deleteProject('le-basilic', projectsRoot, registryPath);

    expect(await projectExists('le-basilic', projectsRoot)).toBe(false);
    expect((await readRegistry(registryPath)).projects).toEqual([]);
  });
});

describe('exportProject', () => {
  let projectsRoot: string;

  beforeEach(async () => {
    projectsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-export-'));
  });

  afterEach(async () => {
    await fs.rm(projectsRoot, { recursive: true, force: true });
  });

  it('generates the final site for every configured language and returns it as a zip', async () => {
    const config: ProjectConfig = {
      name: 'Le Basilic',
      slug: 'le-basilic',
      createdAt: '2026-06-01T10:00:00.000Z',
      languages: ['fr'],
      defaultLanguage: 'fr',
      authorizedEmails: [],
      netlify: null,
      lastPublishedAt: null,
    };
    await writeConfig('le-basilic', config, projectsRoot);
    await writeContent('le-basilic', { 'hero.title': { fr: 'Bienvenue' } }, projectsRoot);

    const sourceDir = path.join(getProjectDir('le-basilic', projectsRoot), 'source');
    await fs.mkdir(sourceDir, { recursive: true });
    await fs.writeFile(path.join(sourceDir, 'index.html'), '<h1 data-edit="hero.title">placeholder</h1>', 'utf-8');

    const zipBuffer = await exportProject('le-basilic', projectsRoot);
    const zip = new AdmZip(zipBuffer);
    const indexHtml = zip.readAsText('index.html');

    expect(indexHtml).toContain('Bienvenue');
    expect(indexHtml).not.toContain('data-edit');
  });

  it('copies client-uploaded assets into the exported zip so /assets/... URLs resolve', async () => {
    const config: ProjectConfig = {
      name: 'Le Basilic',
      slug: 'le-basilic',
      createdAt: '2026-06-01T10:00:00.000Z',
      languages: ['fr'],
      defaultLanguage: 'fr',
      authorizedEmails: [],
      netlify: null,
      lastPublishedAt: null,
    };
    await writeConfig('le-basilic', config, projectsRoot);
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

    const zipBuffer = await exportProject('le-basilic', projectsRoot);
    const zip = new AdmZip(zipBuffer);

    expect(zip.getEntries().some((e) => e.entryName === 'assets/shared/hero-image-123-abcdef.png')).toBe(true);
    expect(zip.readAsText('index.html')).toContain('src="/assets/shared/hero-image-123-abcdef.png"');
  });
});

describe('rollbackProject', () => {
  let projectsRoot: string;

  beforeEach(async () => {
    projectsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-rollback-'));
    vi.mocked(deploySite).mockReset();
  });

  afterEach(async () => {
    await fs.rm(projectsRoot, { recursive: true, force: true });
  });

  it('restores a history snapshot, regenerates dist/, redeploys, and updates lastPublishedAt', async () => {
    const config: ProjectConfig = {
      name: 'Le Basilic',
      slug: 'le-basilic',
      createdAt: '2026-06-01T10:00:00.000Z',
      languages: ['fr'],
      defaultLanguage: 'fr',
      authorizedEmails: [],
      netlify: { siteId: 'site-1', siteName: 'le-basilic', url: 'https://le-basilic.netlify.app' },
      lastPublishedAt: null,
    };
    await writeConfig('le-basilic', config, projectsRoot);
    await writeContent('le-basilic', { 'hero.title': { fr: 'Nouveau texte' } }, projectsRoot);

    const projectDir = getProjectDir('le-basilic', projectsRoot);
    const sourceDir = path.join(projectDir, 'source');
    await fs.mkdir(sourceDir, { recursive: true });
    await fs.writeFile(path.join(sourceDir, 'index.html'), '<h1 data-edit="hero.title">placeholder</h1>', 'utf-8');

    const snapshotFilename = await snapshotContent(projectDir, { 'hero.title': { fr: 'Ancien texte' } });

    vi.mocked(deploySite).mockResolvedValue({ deployId: 'deploy-1', state: 'uploading', deployUrl: 'https://x.netlify.app' });

    const updated = await rollbackProject('le-basilic', snapshotFilename, projectsRoot, 'fake-token');

    expect(await readContent('le-basilic', projectsRoot)).toEqual({ 'hero.title': { fr: 'Ancien texte' } });

    const distHtml = await fs.readFile(path.join(projectDir, 'dist', 'index.html'), 'utf-8');
    expect(distHtml).toContain('Ancien texte');

    expect(vi.mocked(deploySite)).toHaveBeenCalledWith('site-1', expect.any(Buffer), 'fake-token');
    expect(updated.lastPublishedAt).not.toBeNull();
  });

  it('copies client-uploaded assets into dist/assets after rollback, so restored image references resolve', async () => {
    const config: ProjectConfig = {
      name: 'Le Basilic',
      slug: 'le-basilic',
      createdAt: '2026-06-01T10:00:00.000Z',
      languages: ['fr'],
      defaultLanguage: 'fr',
      authorizedEmails: [],
      netlify: { siteId: 'site-1', siteName: 'le-basilic', url: 'https://le-basilic.netlify.app' },
      lastPublishedAt: null,
    };
    await writeConfig('le-basilic', config, projectsRoot);
    await writeContent(
      'le-basilic',
      { 'hero.image': { shared: '/assets/shared/new-image-999-zzzzzz.png' } },
      projectsRoot
    );

    const projectDir = getProjectDir('le-basilic', projectsRoot);
    const sourceDir = path.join(projectDir, 'source');
    await fs.mkdir(sourceDir, { recursive: true });
    await fs.writeFile(path.join(sourceDir, 'index.html'), '<img data-edit-img="hero.image" src="x.png">', 'utf-8');

    // Mirrors what the images upload route leaves on disk: uploads are never
    // deleted, so both the old and the newer image file still exist when
    // rollback restores the old content.json reference.
    const uploadedDir = path.join(projectDir, 'assets', 'shared');
    await fs.mkdir(uploadedDir, { recursive: true });
    await fs.writeFile(path.join(uploadedDir, 'old-image-111-aaaaaa.png'), Buffer.from('old-png-bytes'));
    await fs.writeFile(path.join(uploadedDir, 'new-image-999-zzzzzz.png'), Buffer.from('new-png-bytes'));

    const snapshotFilename = await snapshotContent(projectDir, {
      'hero.image': { shared: '/assets/shared/old-image-111-aaaaaa.png' },
    });

    vi.mocked(deploySite).mockResolvedValue({
      deployId: 'deploy-1',
      state: 'uploading',
      deployUrl: 'https://x.netlify.app',
    });

    await rollbackProject('le-basilic', snapshotFilename, projectsRoot, 'fake-token');

    const copied = path.join(projectDir, 'dist', 'assets', 'shared', 'old-image-111-aaaaaa.png');
    await expect(fs.access(copied)).resolves.toBeUndefined();

    const distHtml = await fs.readFile(path.join(projectDir, 'dist', 'index.html'), 'utf-8');
    expect(distHtml).toContain('src="/assets/shared/old-image-111-aaaaaa.png"');
  });

  it('throws when the project has no associated Netlify site, before touching content or history', async () => {
    const config: ProjectConfig = {
      name: 'Le Basilic',
      slug: 'le-basilic',
      createdAt: '2026-06-01T10:00:00.000Z',
      languages: ['fr'],
      defaultLanguage: 'fr',
      authorizedEmails: [],
      netlify: null,
      lastPublishedAt: null,
    };
    await writeConfig('le-basilic', config, projectsRoot);
    await writeContent('le-basilic', { 'hero.title': { fr: 'Texte' } }, projectsRoot);
    const projectDir = getProjectDir('le-basilic', projectsRoot);
    await fs.mkdir(path.join(projectDir, 'source'), { recursive: true });
    const snapshotFilename = await snapshotContent(projectDir, { 'hero.title': { fr: 'Ancien' } });

    await expect(rollbackProject('le-basilic', snapshotFilename, projectsRoot, 'fake-token')).rejects.toThrow(
      /site Netlify/
    );

    expect(await readContent('le-basilic', projectsRoot)).toEqual({ 'hero.title': { fr: 'Texte' } });
    expect(await listHistory(projectDir)).toHaveLength(1);
  });
});

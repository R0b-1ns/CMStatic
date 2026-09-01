import AdmZip from 'adm-zip';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomBytes } from 'node:crypto';
import { scanHtml, type ScanResult } from './scanner';
import { tagStateBoundText } from './stateBindingService';
import type { ContentMap } from '../types/project';
import { slugify } from '../utils/slugify';
import { getProjectDir, projectExists, readConfig, readContent, writeConfig, writeContent } from './projectStore';
import { upsertProjectSummary, removeProjectSummary } from './projectRegistry';
import { generateSite } from './siteGenerator';
import { zipDirectory } from './zipService';
import { createSite, deploySite } from './netlifyClient';
import { buildAndDeploySite, directoryExists } from './siteDeployService';
import { snapshotContent, readHistorySnapshot } from './historyService';
import type { ProjectConfig } from '../types/project';
import { HttpError } from '../middleware/errorHandler';

/**
 * Throws if `stagingId` isn't exactly the shape `scanUploadedZip` generates
 * (32 lowercase hex chars via randomBytes(16).toString('hex')). Guards against
 * path traversal (e.g. "../../../etc") before it's joined into a filesystem
 * path and copied/deleted.
 */
export function assertSafeStagingId(stagingId: string): void {
  if (!/^[0-9a-f]{32}$/.test(stagingId)) {
    throw new HttpError(400, 'INVALID_STAGING_ID', 'Identifiant de zone de préparation invalide');
  }
}

export interface ScanUploadResult {
  stagingId: string;
  content: ContentMap;
  textKeys: string[];
  imageKeys: string[];
}

export async function walkHtmlFiles(dir: string, base = dir): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walkHtmlFiles(full, base)));
    } else if (entry.isFile() && entry.name.endsWith('.html')) {
      files.push(path.relative(base, full));
    }
  }
  return files;
}

/**
 * Netlify serves `/` from an `index.html` at the site root. Uploaded zips
 * often don't have one (e.g. a single "accueil.html" or "home.html"), which
 * leaves the published site with no working root page. If none of the
 * scanned HTML files is already named index.html, rename the shallowest one
 * (root level preferred, alphabetical as a tiebreaker) in place.
 */
async function ensureIndexHtml(stagingDir: string, htmlFiles: string[]): Promise<string[]> {
  if (htmlFiles.length === 0 || htmlFiles.some((f) => path.basename(f) === 'index.html')) {
    return htmlFiles;
  }

  const [chosen] = [...htmlFiles].sort((a, b) => {
    const depthDiff = a.split(path.sep).length - b.split(path.sep).length;
    return depthDiff !== 0 ? depthDiff : a.localeCompare(b);
  });
  const chosenDir = path.dirname(chosen);
  const renamedFile = chosenDir === '.' ? 'index.html' : path.join(chosenDir, 'index.html');
  await fs.rename(path.join(stagingDir, chosen), path.join(stagingDir, renamedFile));

  return htmlFiles.map((f) => (f === chosen ? renamedFile : f));
}

export interface StagingScanResult {
  content: ContentMap;
  textKeys: string[];
  imageKeys: string[];
}

export async function rescanStagingDir(stagingDir: string, defaultLanguage: string): Promise<StagingScanResult> {
  const htmlFiles = await walkHtmlFiles(stagingDir);
  const content: ContentMap = {};
  const textKeys: string[] = [];
  const imageKeys: string[] = [];

  for (const relFile of htmlFiles) {
    const html = await fs.readFile(path.join(stagingDir, relFile), 'utf-8');
    const result: ScanResult = scanHtml(html, defaultLanguage);
    for (const key of result.textKeys) {
      if (!(key in content)) textKeys.push(key);
      content[key] = result.content[key];
    }
    for (const key of result.imageKeys) {
      if (!(key in content)) imageKeys.push(key);
      content[key] = result.content[key];
    }
  }

  return { content, textKeys, imageKeys };
}

export async function scanUploadedZip(
  zipBuffer: Buffer,
  defaultLanguage: string,
  stagingRoot: string
): Promise<ScanUploadResult> {
  const stagingId = randomBytes(16).toString('hex');
  const stagingDir = path.join(stagingRoot, stagingId);

  try {
    const zip = new AdmZip(zipBuffer);
    await fs.mkdir(stagingDir, { recursive: true });
    zip.extractAllTo(stagingDir, true);
  } catch (err) {
    await fs.rm(stagingDir, { recursive: true, force: true });
    throw new HttpError(400, 'INVALID_ZIP', `Fichier zip invalide : ${(err as Error).message}`);
  }

  await ensureIndexHtml(stagingDir, await walkHtmlFiles(stagingDir));

  const htmlFiles = await walkHtmlFiles(stagingDir);
  for (const relFile of htmlFiles) {
    const filePath = path.join(stagingDir, relFile);
    const html = await fs.readFile(filePath, 'utf-8');
    const tagged = tagStateBoundText(html);
    // Only rewrite when something was actually tagged: tagStateBoundText
    // round-trips through cheerio, which would otherwise reformat every
    // uploaded HTML file and make source/ diverge from what was uploaded.
    if (tagged !== html) {
      await fs.writeFile(filePath, tagged, 'utf-8');
    }
  }

  const scanResult = await rescanStagingDir(stagingDir, defaultLanguage);

  return { stagingId, ...scanResult };
}

export interface CreateProjectParams {
  stagingId: string;
  stagingRoot: string;
  projectsRoot: string;
  registryPath: string;
  name: string;
  languages: string[];
  defaultLanguage: string;
  authorizedEmails: string[];
  content: ContentMap;
  netlifyApiToken: string;
}

export async function createProject(params: CreateProjectParams): Promise<ProjectConfig> {
  const {
    stagingId,
    stagingRoot,
    projectsRoot,
    registryPath,
    name,
    languages,
    defaultLanguage,
    authorizedEmails,
    content,
    netlifyApiToken,
  } = params;

  assertSafeStagingId(stagingId);

  const slug = slugify(name);
  if (!slug) {
    throw new HttpError(400, 'INVALID_NAME', 'Impossible de générer un identifiant à partir de ce nom');
  }
  if (await projectExists(slug, projectsRoot)) {
    throw new HttpError(409, 'SLUG_TAKEN', `Un projet avec le slug "${slug}" existe déjà`);
  }

  const stagingDir = path.join(stagingRoot, stagingId);
  const buildDir = path.join(projectsRoot, '.creating', slug);
  const buildSourceDir = path.join(buildDir, 'source');

  await fs.rm(buildDir, { recursive: true, force: true }); // clear any stale leftover from a prior failed attempt
  await fs.mkdir(buildSourceDir, { recursive: true });
  await fs.cp(stagingDir, buildSourceDir, { recursive: true });

  const site = await createSite(slug, netlifyApiToken);

  let lastPublishedAt: string | null = null;
  try {
    const distDir = path.join(buildDir, 'dist');
    await generateSite({
      sourceDir: buildSourceDir,
      outDir: distDir,
      content,
      languages,
      defaultLanguage,
    });
    const zipBuffer = await zipDirectory(distDir);
    await deploySite(site.siteId, zipBuffer, netlifyApiToken);
    lastPublishedAt = new Date().toISOString();
  } catch (err) {
    // The Netlify site already exists at this point (createSite succeeded), so
    // failing the whole creation over a flaky first deploy would strand the
    // project in .creating/ with a leaked, empty Netlify site and no way for
    // the admin to recover it short of a manual filesystem fix. Instead, leave
    // lastPublishedAt null and let creation finish — the admin can retry from
    // the "Publish" button (see Task 3).
    console.warn(`Initial deploy failed for project "${slug}":`, err);
  }

  const config: ProjectConfig = {
    name,
    slug,
    createdAt: new Date().toISOString(),
    languages,
    defaultLanguage,
    authorizedEmails,
    netlify: site,
    lastPublishedAt,
  };

  await fs.writeFile(path.join(buildDir, 'config.json'), JSON.stringify(config, null, 2), 'utf-8');
  await fs.writeFile(path.join(buildDir, 'content.json'), JSON.stringify(content, null, 2), 'utf-8');

  const finalDir = getProjectDir(slug, projectsRoot);
  await fs.rename(buildDir, finalDir);

  await fs.rm(stagingDir, { recursive: true, force: true }); // only remove the staged upload after full success

  await upsertProjectSummary(registryPath, config);

  return config;
}

export async function deleteProject(slug: string, projectsRoot: string, registryPath: string): Promise<void> {
  const dir = getProjectDir(slug, projectsRoot);
  await fs.rm(dir, { recursive: true, force: true });
  await removeProjectSummary(registryPath, slug);
}

export async function exportProject(slug: string, projectsRoot: string): Promise<Buffer> {
  const config = await readConfig(slug, projectsRoot);
  const content = await readContent(slug, projectsRoot);
  const projectDir = getProjectDir(slug, projectsRoot);
  const sourceDir = path.join(projectDir, 'source');

  const exportDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-export-'));
  try {
    const projectAssetsDir = path.join(projectDir, 'assets');
    const hasAssets = await directoryExists(projectAssetsDir);
    await generateSite({
      sourceDir,
      outDir: exportDir,
      content,
      languages: config.languages,
      defaultLanguage: config.defaultLanguage,
      ...(hasAssets ? { assetsDir: projectAssetsDir } : {}),
    });
    return await zipDirectory(exportDir);
  } finally {
    await fs.rm(exportDir, { recursive: true, force: true });
  }
}

export async function rollbackProject(
  slug: string,
  historyFilename: string,
  projectsRoot: string,
  netlifyApiToken: string
): Promise<ProjectConfig> {
  const config = await readConfig(slug, projectsRoot);

  if (!config.netlify) {
    throw new HttpError(409, 'NO_NETLIFY_SITE', `Le projet "${slug}" n'a pas encore de site Netlify associé`);
  }

  const projectDir = getProjectDir(slug, projectsRoot);
  const sourceDir = path.join(projectDir, 'source');

  const currentContent = await readContent(slug, projectsRoot);
  await snapshotContent(projectDir, currentContent);

  const restoredContent = await readHistorySnapshot(projectDir, historyFilename);
  await writeContent(slug, restoredContent, projectsRoot);

  const distDir = path.join(projectDir, 'dist');
  await buildAndDeploySite({
    projectDir,
    sourceDir,
    distDir,
    content: restoredContent,
    languages: config.languages,
    defaultLanguage: config.defaultLanguage,
    siteId: config.netlify.siteId,
    netlifyApiToken,
  });

  const updatedConfig: ProjectConfig = { ...config, lastPublishedAt: new Date().toISOString() };
  await writeConfig(slug, updatedConfig, projectsRoot);

  return updatedConfig;
}

import AdmZip from 'adm-zip';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomBytes } from 'node:crypto';
import { scanHtml, type ScanResult } from './scanner';
import type { ContentMap } from '../types/project';
import { slugify } from '../utils/slugify';
import { getProjectDir, projectExists, readConfig, readContent, writeConfig, writeContent } from './projectStore';
import { upsertProjectSummary, removeProjectSummary } from './projectRegistry';
import { generateSite } from './siteGenerator';
import { zipDirectory } from './zipService';
import { createSite, deploySite } from './netlifyClient';
import { snapshotContent, readHistorySnapshot } from './historyService';
import type { ProjectConfig } from '../types/project';

export interface ScanUploadResult {
  stagingId: string;
  content: ContentMap;
  textKeys: string[];
  imageKeys: string[];
}

async function walkHtmlFiles(dir: string, base = dir): Promise<string[]> {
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

export async function scanUploadedZip(
  zipBuffer: Buffer,
  defaultLanguage: string,
  stagingRoot: string
): Promise<ScanUploadResult> {
  const stagingId = randomBytes(16).toString('hex');
  const stagingDir = path.join(stagingRoot, stagingId);
  await fs.mkdir(stagingDir, { recursive: true });

  const zip = new AdmZip(zipBuffer);
  zip.extractAllTo(stagingDir, true);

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

  return { stagingId, content, textKeys, imageKeys };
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

  const slug = slugify(name);
  if (await projectExists(slug, projectsRoot)) {
    throw new Error(`Un projet avec le slug "${slug}" existe déjà`);
  }

  const stagingDir = path.join(stagingRoot, stagingId);
  const buildDir = path.join(projectsRoot, '.creating', slug);
  const buildSourceDir = path.join(buildDir, 'source');

  await fs.mkdir(path.dirname(buildSourceDir), { recursive: true });
  await fs.cp(stagingDir, buildSourceDir, { recursive: true });
  await fs.rm(stagingDir, { recursive: true, force: true });

  const site = await createSite(slug, netlifyApiToken);

  const config: ProjectConfig = {
    name,
    slug,
    createdAt: new Date().toISOString(),
    languages,
    defaultLanguage,
    authorizedEmails,
    netlify: site,
    lastPublishedAt: null,
  };

  await fs.writeFile(path.join(buildDir, 'config.json'), JSON.stringify(config, null, 2), 'utf-8');
  await fs.writeFile(path.join(buildDir, 'content.json'), JSON.stringify(content, null, 2), 'utf-8');

  const finalDir = getProjectDir(slug, projectsRoot);
  await fs.rename(buildDir, finalDir);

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
    await generateSite({
      sourceDir,
      outDir: exportDir,
      content,
      languages: config.languages,
      defaultLanguage: config.defaultLanguage,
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
  const projectDir = getProjectDir(slug, projectsRoot);
  const sourceDir = path.join(projectDir, 'source');

  const currentContent = await readContent(slug, projectsRoot);
  await snapshotContent(projectDir, currentContent);

  const restoredContent = await readHistorySnapshot(projectDir, historyFilename);
  await writeContent(slug, restoredContent, projectsRoot);

  const distDir = path.join(projectDir, 'dist');
  await generateSite({
    sourceDir,
    outDir: distDir,
    content: restoredContent,
    languages: config.languages,
    defaultLanguage: config.defaultLanguage,
  });

  if (!config.netlify) {
    throw new Error(`Le projet "${slug}" n'a pas encore de site Netlify associé`);
  }

  const zipBuffer = await zipDirectory(distDir);
  await deploySite(config.netlify.siteId, zipBuffer, netlifyApiToken);

  const updatedConfig: ProjectConfig = { ...config, lastPublishedAt: new Date().toISOString() };
  await writeConfig(slug, updatedConfig, projectsRoot);

  return updatedConfig;
}

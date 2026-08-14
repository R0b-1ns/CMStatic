import path from 'node:path';
import { promises as fs } from 'node:fs';
import { readConfig, readContent, writeConfig, getProjectDir } from './projectStore';
import { snapshotContentIfChanged } from './historyService';
import { generateSite } from './siteGenerator';
import { zipDirectory } from './zipService';
import { deploySite } from './netlifyClient';
import { HttpError } from '../middleware/errorHandler';
import type { ProjectConfig } from '../types/project';

async function directoryExists(dir: string): Promise<boolean> {
  try {
    const stats = await fs.stat(dir);
    return stats.isDirectory();
  } catch {
    return false;
  }
}

export async function publishProject(
  slug: string,
  projectsRoot: string,
  netlifyApiToken: string
): Promise<ProjectConfig> {
  const config = await readConfig(slug, projectsRoot);

  // Checked BEFORE snapshotContent: history is capped at MAX_HISTORY entries and
  // every snapshot rotates the oldest one out, so failing late here would let a
  // client on a site-less project silently evict all their rollback history just
  // by clicking "Publier" a few times. Fail fast when the precondition for a
  // successful publish can't be met; the snapshot-before-deploy ordering below
  // is unchanged.
  if (!config.netlify) {
    throw new HttpError(409, 'NO_NETLIFY_SITE', `Le projet "${slug}" n'a pas encore de site Netlify associé`);
  }

  const projectDir = getProjectDir(slug, projectsRoot);
  const sourceDir = path.join(projectDir, 'source');
  const content = await readContent(slug, projectsRoot);

  await snapshotContentIfChanged(projectDir, content);

  const distDir = path.join(projectDir, 'dist');
  // Client-uploaded images live in projects/<slug>/assets/ and are referenced
  // from content.json as root-relative /assets/... URLs, so they must be copied
  // into dist/assets/ or every published page 404s on every uploaded image.
  // The directory only exists once a first image has been uploaded, and fs.cp
  // throws ENOENT on a missing source, so it is only passed when present.
  const projectAssetsDir = path.join(projectDir, 'assets');
  const hasAssets = await directoryExists(projectAssetsDir);
  await generateSite({
    sourceDir,
    outDir: distDir,
    content,
    languages: config.languages,
    defaultLanguage: config.defaultLanguage,
    ...(hasAssets ? { assetsDir: projectAssetsDir } : {}),
  });

  const zipBuffer = await zipDirectory(distDir);
  await deploySite(config.netlify.siteId, zipBuffer, netlifyApiToken);

  const updatedConfig: ProjectConfig = { ...config, lastPublishedAt: new Date().toISOString() };
  await writeConfig(slug, updatedConfig, projectsRoot);

  return updatedConfig;
}

import path from 'node:path';
import { readConfig, readContent, writeConfig, getProjectDir } from './projectStore';
import { snapshotContent } from './historyService';
import { generateSite } from './siteGenerator';
import { zipDirectory } from './zipService';
import { deploySite } from './netlifyClient';
import { HttpError } from '../middleware/errorHandler';
import type { ProjectConfig } from '../types/project';

export async function publishProject(
  slug: string,
  projectsRoot: string,
  netlifyApiToken: string
): Promise<ProjectConfig> {
  const config = await readConfig(slug, projectsRoot);
  const projectDir = getProjectDir(slug, projectsRoot);
  const sourceDir = path.join(projectDir, 'source');
  const content = await readContent(slug, projectsRoot);

  await snapshotContent(projectDir, content);

  const distDir = path.join(projectDir, 'dist');
  await generateSite({
    sourceDir,
    outDir: distDir,
    content,
    languages: config.languages,
    defaultLanguage: config.defaultLanguage,
  });

  if (!config.netlify) {
    throw new HttpError(409, 'NO_NETLIFY_SITE', `Le projet "${slug}" n'a pas encore de site Netlify associé`);
  }

  const zipBuffer = await zipDirectory(distDir);
  await deploySite(config.netlify.siteId, zipBuffer, netlifyApiToken);

  const updatedConfig: ProjectConfig = { ...config, lastPublishedAt: new Date().toISOString() };
  await writeConfig(slug, updatedConfig, projectsRoot);

  return updatedConfig;
}

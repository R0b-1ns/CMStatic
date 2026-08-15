import path from 'node:path';
import { readConfig, readContent, writeConfig, getProjectDir } from './projectStore';
import { snapshotContentIfChanged } from './historyService';
import { buildAndDeploySite } from './siteDeployService';
import { HttpError } from '../middleware/errorHandler';
import type { ProjectConfig } from '../types/project';

export async function publishProject(
  slug: string,
  projectsRoot: string,
  netlifyApiToken: string
): Promise<ProjectConfig> {
  const config = await readConfig(slug, projectsRoot);

  // Checked BEFORE snapshotContentIfChanged: history is capped at MAX_HISTORY
  // entries and every snapshot rotates the oldest one out, so failing late
  // here would let a client on a site-less project silently evict all their
  // rollback history just by clicking "Publier" a few times. Fail fast when
  // the precondition for a successful publish can't be met.
  if (!config.netlify) {
    throw new HttpError(409, 'NO_NETLIFY_SITE', `Le projet "${slug}" n'a pas encore de site Netlify associé`);
  }

  const projectDir = getProjectDir(slug, projectsRoot);
  const sourceDir = path.join(projectDir, 'source');
  const content = await readContent(slug, projectsRoot);

  await snapshotContentIfChanged(projectDir, content);

  const distDir = path.join(projectDir, 'dist');
  await buildAndDeploySite({
    projectDir,
    sourceDir,
    distDir,
    content,
    languages: config.languages,
    defaultLanguage: config.defaultLanguage,
    siteId: config.netlify.siteId,
    netlifyApiToken,
  });

  const updatedConfig: ProjectConfig = { ...config, lastPublishedAt: new Date().toISOString() };
  await writeConfig(slug, updatedConfig, projectsRoot);

  return updatedConfig;
}

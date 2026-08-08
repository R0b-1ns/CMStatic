import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ProjectConfig, ContentMap } from '../types/project';

export function getProjectDir(slug: string, projectsRoot: string): string {
  return path.join(projectsRoot, slug);
}

export async function projectExists(slug: string, projectsRoot: string): Promise<boolean> {
  try {
    await fs.access(getProjectDir(slug, projectsRoot));
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}

export async function readConfig(slug: string, projectsRoot: string): Promise<ProjectConfig> {
  const file = path.join(getProjectDir(slug, projectsRoot), 'config.json');
  const raw = await fs.readFile(file, 'utf-8');
  return JSON.parse(raw) as ProjectConfig;
}

export async function writeConfig(slug: string, config: ProjectConfig, projectsRoot: string): Promise<void> {
  const dir = getProjectDir(slug, projectsRoot);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'config.json'), JSON.stringify(config, null, 2), 'utf-8');
}

export async function readContent(slug: string, projectsRoot: string): Promise<ContentMap> {
  const file = path.join(getProjectDir(slug, projectsRoot), 'content.json');
  const raw = await fs.readFile(file, 'utf-8');
  return JSON.parse(raw) as ContentMap;
}

export async function writeContent(slug: string, content: ContentMap, projectsRoot: string): Promise<void> {
  const dir = getProjectDir(slug, projectsRoot);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'content.json'), JSON.stringify(content, null, 2), 'utf-8');
}

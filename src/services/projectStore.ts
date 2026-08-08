import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ProjectConfig, ContentMap } from '../types/project';
import { writeJsonAtomic } from '../utils/writeJsonAtomic';

/**
 * Throws if `slug` is not a single, safe path segment. Guards against path
 * traversal (e.g. "../../etc") before the slug is joined into a filesystem
 * path. Later plans' HTTP routes should call this directly on request input
 * before it ever reaches the filesystem layer.
 */
export function assertSafeSlug(slug: string): void {
  if (!slug || slug !== path.basename(slug) || slug.startsWith('.')) {
    throw new Error(`Unsafe project slug: ${JSON.stringify(slug)}`);
  }
}

export function getProjectDir(slug: string, projectsRoot: string): string {
  assertSafeSlug(slug);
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
  await writeJsonAtomic(path.join(dir, 'config.json'), config);
}

export async function readContent(slug: string, projectsRoot: string): Promise<ContentMap> {
  const file = path.join(getProjectDir(slug, projectsRoot), 'content.json');
  const raw = await fs.readFile(file, 'utf-8');
  return JSON.parse(raw) as ContentMap;
}

export async function writeContent(slug: string, content: ContentMap, projectsRoot: string): Promise<void> {
  const dir = getProjectDir(slug, projectsRoot);
  await fs.mkdir(dir, { recursive: true });
  await writeJsonAtomic(path.join(dir, 'content.json'), content);
}

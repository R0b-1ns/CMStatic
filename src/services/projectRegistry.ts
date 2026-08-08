import { promises as fs } from 'node:fs';
import type { ProjectConfig, ProjectSummary, ProjectsRegistry } from '../types/project';
import { writeJsonAtomic } from '../utils/writeJsonAtomic';

export async function readRegistry(registryPath: string): Promise<ProjectsRegistry> {
  try {
    const raw = await fs.readFile(registryPath, 'utf-8');
    return JSON.parse(raw) as ProjectsRegistry;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { projects: [] };
    throw err;
  }
}

export async function writeRegistry(registryPath: string, registry: ProjectsRegistry): Promise<void> {
  await writeJsonAtomic(registryPath, registry);
}

export function toSummary(config: ProjectConfig): ProjectSummary {
  return {
    slug: config.slug,
    name: config.name,
    languages: [...config.languages],
    createdAt: config.createdAt,
    lastPublishedAt: config.lastPublishedAt,
    liveUrl: config.netlify?.url ?? null,
  };
}

export async function upsertProjectSummary(registryPath: string, config: ProjectConfig): Promise<void> {
  const registry = await readRegistry(registryPath);
  const summary = toSummary(config);
  const idx = registry.projects.findIndex((p) => p.slug === config.slug);
  if (idx === -1) registry.projects.push(summary);
  else registry.projects[idx] = summary;
  await writeRegistry(registryPath, registry);
}

export async function removeProjectSummary(registryPath: string, slug: string): Promise<void> {
  const registry = await readRegistry(registryPath);
  registry.projects = registry.projects.filter((p) => p.slug !== slug);
  await writeRegistry(registryPath, registry);
}

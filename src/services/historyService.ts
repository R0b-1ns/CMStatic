import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { ContentMap } from '../types/project';
import { MAX_HISTORY } from '../config/constants';
import { writeJsonAtomic } from '../utils/writeJsonAtomic';

/**
 * This module intentionally doesn't know about `slug`/`projectsRoot` itself —
 * callers must derive `projectDir` via `projectStore.getProjectDir(slug, projectsRoot)`.
 */

function historyDir(projectDir: string): string {
  return path.join(projectDir, 'history');
}

function timestampFilename(date = new Date()): string {
  const iso = date.toISOString().replace(/[:.]/g, '-');
  const suffix = randomBytes(2).toString('hex');
  return `${iso}-${suffix}.json`;
}

/**
 * Throws unless `filename` is a single safe path segment matching the
 * snapshot filename shape produced by timestampFilename(). Guards against
 * path traversal (e.g. "../../etc/passwd") before joining into a filesystem path.
 */
function assertSafeSnapshotFilename(filename: string): void {
  if (
    !filename ||
    filename !== path.basename(filename) ||
    filename.startsWith('.') ||
    !filename.endsWith('.json')
  ) {
    throw new Error(`Unsafe history snapshot filename: ${JSON.stringify(filename)}`);
  }
}

export async function snapshotContent(projectDir: string, content: ContentMap): Promise<string> {
  const dir = historyDir(projectDir);
  await fs.mkdir(dir, { recursive: true });
  const filename = timestampFilename();
  await writeJsonAtomic(path.join(dir, filename), content);
  await rotateHistory(projectDir);
  return filename;
}

export async function listHistory(projectDir: string): Promise<string[]> {
  const dir = historyDir(projectDir);
  try {
    const files = await fs.readdir(dir);
    return files.filter((f) => f.endsWith('.json')).sort().reverse();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
}

export async function rotateHistory(projectDir: string, max: number = MAX_HISTORY): Promise<void> {
  const files = await listHistory(projectDir);
  const toDelete = files.slice(max);
  await Promise.all(toDelete.map((f) => fs.unlink(path.join(historyDir(projectDir), f))));
}

export async function readHistorySnapshot(projectDir: string, filename: string): Promise<ContentMap> {
  assertSafeSnapshotFilename(filename);
  const raw = await fs.readFile(path.join(historyDir(projectDir), filename), 'utf-8');
  return JSON.parse(raw) as ContentMap;
}

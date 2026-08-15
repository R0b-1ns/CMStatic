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

export function parseSnapshotTimestamp(filename: string): string {
  const match = filename.match(
    /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z-[0-9a-f]{4}\.json$/
  );
  if (!match) {
    throw new Error(`Cannot parse timestamp from snapshot filename: ${filename}`);
  }
  const [, date, h, m, s, ms] = match;
  return `${date}T${h}:${m}:${s}.${ms}Z`;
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

function canonicalizeContent(content: ContentMap): string {
  const sortedKeys = Object.keys(content).sort();
  const normalized = sortedKeys.map((key) => {
    const entry = content[key];
    const sortedLangs = Object.keys(entry).sort();
    return [key, sortedLangs.map((lang) => [lang, entry[lang]])];
  });
  return JSON.stringify(normalized);
}

/**
 * Same as snapshotContent, but skips writing a new snapshot (and returns
 * null) when content is identical to the most recent existing snapshot —
 * so republishing unchanged content (e.g. retrying a failed deploy) doesn't
 * burn through MAX_HISTORY and evict real rollback points.
 */
export async function snapshotContentIfChanged(projectDir: string, content: ContentMap): Promise<string | null> {
  const [latest] = await listHistory(projectDir);
  if (latest) {
    const previous = await readHistorySnapshot(projectDir, latest);
    if (canonicalizeContent(previous) === canonicalizeContent(content)) {
      return null;
    }
  }
  return snapshotContent(projectDir, content);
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

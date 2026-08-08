import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { ContentMap } from '../types/project';
import { MAX_HISTORY } from '../config/constants';

function historyDir(projectDir: string): string {
  return path.join(projectDir, 'history');
}

function timestampFilename(date = new Date()): string {
  const iso = date.toISOString().replace(/[:.]/g, '-');
  const suffix = randomBytes(2).toString('hex');
  return `${iso}-${suffix}.json`;
}

export async function snapshotContent(projectDir: string, content: ContentMap): Promise<string> {
  const dir = historyDir(projectDir);
  await fs.mkdir(dir, { recursive: true });
  const filename = timestampFilename();
  await fs.writeFile(path.join(dir, filename), JSON.stringify(content, null, 2), 'utf-8');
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
  const raw = await fs.readFile(path.join(historyDir(projectDir), filename), 'utf-8');
  return JSON.parse(raw) as ContentMap;
}

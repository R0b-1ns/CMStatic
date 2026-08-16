import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  snapshotContent,
  snapshotContentIfChanged,
  listHistory,
  rotateHistory,
  readHistorySnapshot,
  parseSnapshotTimestamp,
} from '../../src/services/historyService';

let projectDir: string;

beforeEach(async () => {
  projectDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-history-'));
});

afterEach(async () => {
  await fs.rm(projectDir, { recursive: true, force: true });
});

describe('snapshotContent', () => {
  it('writes a JSON snapshot file into history/', async () => {
    const content = { 'hero.title': { fr: 'Bonjour' } };
    const filename = await snapshotContent(projectDir, content);
    const raw = await fs.readFile(path.join(projectDir, 'history', filename), 'utf-8');
    expect(JSON.parse(raw)).toEqual(content);
  });
});

describe('rotateHistory', () => {
  it('keeps only the most recent snapshots up to the given max', async () => {
    const dir = path.join(projectDir, 'history');
    await fs.mkdir(dir, { recursive: true });
    const names = [
      '2026-01-01T00-00-00-000Z-aa.json',
      '2026-01-02T00-00-00-000Z-bb.json',
      '2026-01-03T00-00-00-000Z-cc.json',
      '2026-01-04T00-00-00-000Z-dd.json',
      '2026-01-05T00-00-00-000Z-ee.json',
      '2026-01-06T00-00-00-000Z-ff.json',
      '2026-01-07T00-00-00-000Z-gg.json',
    ];
    for (const name of names) {
      await fs.writeFile(path.join(dir, name), '{}', 'utf-8');
    }
    await rotateHistory(projectDir, 5);
    const remaining = await fs.readdir(dir);
    expect(remaining.sort()).toEqual(names.slice(2).sort());
  });
});

describe('listHistory', () => {
  it('returns filenames sorted most-recent first, by timestamp not creation order', async () => {
    const dir = path.join(projectDir, 'history');
    await fs.mkdir(dir, { recursive: true });
    const earlier = '2026-01-01T00-00-00-000Z-aa.json';
    const later = '2026-06-15T12-30-00-000Z-bb.json';
    // Deliberately write the LATER-timestamped file first, and the
    // EARLIER-timestamped file second, so a test that passed merely because
    // it happened to match call order would fail here.
    await fs.writeFile(path.join(dir, later), '{}', 'utf-8');
    await fs.writeFile(path.join(dir, earlier), '{}', 'utf-8');

    const files = await listHistory(projectDir);
    expect(files).toEqual([later, earlier]);
  });
});

describe('snapshotContentIfChanged', () => {
  it('returns null and writes nothing when content matches the most recent snapshot', async () => {
    const content = { 'hero.title': { fr: 'Bonjour' } };
    const first = await snapshotContentIfChanged(projectDir, content);
    expect(first).not.toBeNull();

    const second = await snapshotContentIfChanged(projectDir, content);
    expect(second).toBeNull();

    const files = await listHistory(projectDir);
    expect(files).toHaveLength(1);
  });

  it('writes a new snapshot when content differs from the most recent one', async () => {
    await snapshotContentIfChanged(projectDir, { 'hero.title': { fr: 'Bonjour' } });
    const second = await snapshotContentIfChanged(projectDir, { 'hero.title': { fr: 'Salut' } });
    expect(second).not.toBeNull();

    const files = await listHistory(projectDir);
    expect(files).toHaveLength(2);
  });

  it('treats key order as insignificant when comparing content', async () => {
    await snapshotContentIfChanged(projectDir, { a: { fr: '1' }, b: { fr: '2' } });
    const second = await snapshotContentIfChanged(projectDir, { b: { fr: '2' }, a: { fr: '1' } });
    expect(second).toBeNull();
  });
});

describe('readHistorySnapshot', () => {
  it('round-trips a snapshot', async () => {
    const content = { 'x.y': { fr: 'z' } };
    const filename = await snapshotContent(projectDir, content);
    const result = await readHistorySnapshot(projectDir, filename);
    expect(result).toEqual(content);
  });

  it('throws for a filename that attempts path traversal', async () => {
    await expect(readHistorySnapshot(projectDir, '../../etc/passwd')).rejects.toThrow();
  });
});

describe('parseSnapshotTimestamp', () => {
  it('reconstructs the ISO timestamp from a snapshot filename', () => {
    expect(parseSnapshotTimestamp('2026-01-01T00-00-00-000Z-aa12.json')).toBe('2026-01-01T00:00:00.000Z');
  });

  it('throws for a filename that does not match the expected shape', () => {
    expect(() => parseSnapshotTimestamp('not-a-snapshot.json')).toThrow(/Cannot parse timestamp/);
  });
});

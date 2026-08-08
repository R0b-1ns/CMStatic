import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { writeJsonAtomic } from '../../src/utils/writeJsonAtomic';

let dir: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-atomic-'));
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe('writeJsonAtomic', () => {
  it('writes valid JSON that round-trips via JSON.parse', async () => {
    const filePath = path.join(dir, 'data.json');
    const data = { hello: 'world', nested: { count: 3 } };

    await writeJsonAtomic(filePath, data);

    const raw = await fs.readFile(filePath, 'utf-8');
    expect(JSON.parse(raw)).toEqual(data);
  });

  it('leaves no .tmp file behind after a successful write', async () => {
    const filePath = path.join(dir, 'data.json');
    await writeJsonAtomic(filePath, { a: 1 });

    const entries = await fs.readdir(dir);
    expect(entries).toEqual(['data.json']);
    expect(entries.some((f) => f.endsWith('.tmp'))).toBe(false);
  });
});

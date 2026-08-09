import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import AdmZip from 'adm-zip';
import { zipDirectory } from '../../src/services/zipService';

let dir: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-zip-'));
  await fs.mkdir(path.join(dir, 'sub'), { recursive: true });
  await fs.writeFile(path.join(dir, 'index.html'), '<h1>Hello</h1>', 'utf-8');
  await fs.writeFile(path.join(dir, 'sub', 'about.html'), '<h1>About</h1>', 'utf-8');
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe('zipDirectory', () => {
  it('zips every file in the directory tree with paths relative to the root', async () => {
    const buffer = await zipDirectory(dir);
    const zip = new AdmZip(buffer);
    const entries = zip.getEntries().map((e) => e.entryName).sort();

    expect(entries).toEqual(['index.html', 'sub/about.html']);
    expect(zip.readAsText('index.html')).toBe('<h1>Hello</h1>');
    expect(zip.readAsText('sub/about.html')).toBe('<h1>About</h1>');
  });
});

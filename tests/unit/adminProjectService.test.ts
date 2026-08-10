import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import AdmZip from 'adm-zip';
import { scanUploadedZip } from '../../src/services/adminProjectService';

let stagingRoot: string;

beforeEach(async () => {
  stagingRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-staging-'));
});

afterEach(async () => {
  await fs.rm(stagingRoot, { recursive: true, force: true });
});

describe('scanUploadedZip', () => {
  it('extracts the zip to a staging directory and scans every HTML file', async () => {
    const zip = new AdmZip();
    zip.addFile('index.html', Buffer.from('<html><body><h1 data-edit="hero.title">Bienvenue</h1></body></html>'));
    zip.addFile('about.html', Buffer.from('<html><body><p data-edit="about.text">Qui sommes-nous</p></body></html>'));
    const zipBuffer = zip.toBuffer();

    const result = await scanUploadedZip(zipBuffer, 'fr', stagingRoot);

    expect(result.stagingId).toMatch(/^[0-9a-f]{32}$/);
    expect(result.textKeys.sort()).toEqual(['about.text', 'hero.title']);
    expect(result.content['hero.title']).toEqual({ fr: 'Bienvenue' });
    expect(result.content['about.text']).toEqual({ fr: 'Qui sommes-nous' });

    const extractedFile = await fs.readFile(path.join(stagingRoot, result.stagingId, 'index.html'), 'utf-8');
    expect(extractedFile).toContain('data-edit="hero.title"');
  });

  it('merges keys across multiple HTML files without duplicating key names', async () => {
    const zip = new AdmZip();
    zip.addFile('a.html', Buffer.from('<img data-edit-img="logo" src="logo.png" />'));
    zip.addFile('sub/b.html', Buffer.from('<img data-edit-img="logo" src="logo.png" />'));
    const zipBuffer = zip.toBuffer();

    const result = await scanUploadedZip(zipBuffer, 'fr', stagingRoot);

    expect(result.imageKeys).toEqual(['logo']);
  });
});

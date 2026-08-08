import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import * as cheerio from 'cheerio';
import { scanHtml } from '../../src/services/scanner';
import { writeContent, readContent } from '../../src/services/projectStore';
import { generateSite } from '../../src/services/siteGenerator';

// Full pipeline: scanner -> projectStore (persistence round-trip) -> siteGenerator.
// No single-module test exercises this whole chain, which is exactly why the
// "blank on missing key" (siteGenerator) and "seed '' for background-image"
// (scanner) bugs went undetected — each module's own tests always supplied a
// content entry for every key they exercised. This test proves that scanning
// a page, persisting the result, reading it back, and regenerating the site
// reproduces the original page's visible content for the language it was
// scanned from.

describe('integration: scanner -> projectStore -> siteGenerator', () => {
  let sourceDir: string;
  let projectsRoot: string;
  let outParent: string;
  let outDir: string;

  const slug = 'le-basilic';

  const sourceHtml = `<html><body>
    <h1 data-edit="hero.title">Bienvenue chez nous</h1>
    <div data-edit-img="hero.bg" style="background-image: url(hero.jpg); height: 300px;"></div>
    <img data-edit-img="about.photo" src="about.jpg" />
  </body></html>`;

  beforeEach(async () => {
    sourceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-int-src-'));
    projectsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-int-projects-'));
    outParent = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-int-out-'));
    outDir = path.join(outParent, 'dist');

    await fs.writeFile(path.join(sourceDir, 'index.html'), sourceHtml, 'utf-8');
  });

  afterEach(async () => {
    await fs.rm(sourceDir, { recursive: true, force: true });
    await fs.rm(projectsRoot, { recursive: true, force: true });
    await fs.rm(outParent, { recursive: true, force: true });
  });

  it('reproduces the original text and image content after scan -> persist -> generate', async () => {
    const { content: scannedContent } = scanHtml(sourceHtml, 'fr');

    await writeContent(slug, scannedContent, projectsRoot);
    const persistedContent = await readContent(slug, projectsRoot);

    await generateSite({
      sourceDir,
      outDir,
      content: persistedContent,
      languages: ['fr'],
      defaultLanguage: 'fr',
    });

    const generatedHtml = await fs.readFile(path.join(outDir, 'index.html'), 'utf-8');
    const $ = cheerio.load(generatedHtml);

    expect(generatedHtml).toContain('Bienvenue chez nous');
    expect($('div').attr('style')).toContain('background-image: url("hero.jpg")');
    expect(generatedHtml).toContain('src="about.jpg"');
  });
});

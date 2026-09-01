import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import * as cheerio from 'cheerio';
import { renderHtmlForLanguage, generateSite } from '../../src/services/siteGenerator';

describe('renderHtmlForLanguage', () => {
  const content = {
    'hero.title': { fr: 'Bienvenue', en: 'Welcome' },
    'hero.subtitle': { fr: 'Cuisine méditerranéenne', en: '' },
    'hero.image': { shared: 'assets/hero.jpg' },
  };

  it('injects the text value for the requested language', () => {
    const html = `<h1 data-edit="hero.title">placeholder</h1>`;
    const result = renderHtmlForLanguage(html, content, 'en', 'fr');
    expect(result).toContain('Welcome');
    expect(result).not.toContain('data-edit');
  });

  it('falls back to the default language when the translation is missing or empty', () => {
    const html = `<p data-edit="hero.subtitle">placeholder</p>`;
    const result = renderHtmlForLanguage(html, content, 'en', 'fr');
    expect(result).toContain('Cuisine méditerranéenne');
  });

  it('sets the img src from a shared image entry', () => {
    const html = `<img data-edit-img="hero.image" src="old.jpg" />`;
    const result = renderHtmlForLanguage(html, content, 'en', 'fr');
    expect(result).toContain('src="assets/hero.jpg"');
    expect(result).not.toContain('data-edit-img');
  });

  it('sets background-image on non-img elements', () => {
    const html = `<div data-edit-img="hero.image" style="height:200px;"></div>`;
    const result = renderHtmlForLanguage(html, content, 'en', 'fr');
    const $ = cheerio.load(result);
    expect($('div').attr('style')).toContain('background-image: url("assets/hero.jpg")');
  });

  it('leaves existing text untouched when the data-edit key has no entry at all in content', () => {
    const html = `<h1 data-edit="missing.key">Original Text</h1>`;
    const result = renderHtmlForLanguage(html, content, 'en', 'fr');
    expect(result).toContain('Original Text');
    expect(result).not.toContain('data-edit=');
  });

  it('leaves existing src untouched when the data-edit-img key has no entry at all in content', () => {
    const html = `<img data-edit-img="missing.image" src="original.jpg" />`;
    const result = renderHtmlForLanguage(html, content, 'en', 'fr');
    expect(result).toContain('src="original.jpg"');
    expect(result).not.toContain('data-edit-img');
  });
});

describe('renderHtmlForLanguage: state-bound text', () => {
  const stateBoundHtml = `<html><body>
    <button data-edit="dynamic.share-label" data-edit-state="shareLabel">{{ shareLabel }}</button>
    <script type="text/x-dc">
class Component extends DCLogic {
  state = { shareLabel: 'Share this card' };
  renderVals() {
    return {
      shareLabel: this.state.shareLabel,
      share: async () => {
        this.setState({ shareLabel: 'Link copied' });
        setTimeout(() => this.setState({ shareLabel: 'Share this card' }), 2000);
      }
    };
  }
}
    </script>
  </body></html>`;

  it('patches both the state initializer and a same-literal reset call, and strips data-edit-state', () => {
    const content = { 'dynamic.share-label': { fr: 'Partager cette carte' } };
    const result = renderHtmlForLanguage(stateBoundHtml, content, 'fr', 'fr');

    expect((result.match(/shareLabel: 'Partager cette carte'/g) ?? []).length).toBe(2);
    expect(result).not.toContain('Share this card');
    expect(result).toContain('Link copied');
    expect(result).not.toContain('data-edit-state');
    expect(result).not.toContain('data-edit=');
  });

  it('still applies the plain text substitution and strips data-edit-state when the linked script key cannot be found', () => {
    const html = `<button data-edit="dynamic.share-label" data-edit-state="missingKey">{{ shareLabel }}</button>`;
    const content = { 'dynamic.share-label': { fr: 'Partager cette carte' } };
    const result = renderHtmlForLanguage(html, content, 'fr', 'fr');

    expect(result).toContain('Partager cette carte');
    expect(result).not.toContain('data-edit-state');
    expect(result).not.toContain('data-edit=');
  });

  it('neutralizes a </script> breakout attempt in the patched value instead of injecting a raw closing tag', () => {
    const malicious = "</script><script>alert(1)</script>";
    const content = { 'dynamic.share-label': { fr: malicious } };
    const result = renderHtmlForLanguage(stateBoundHtml, content, 'fr', 'fr');

    // The dangerous raw sequence must never appear anywhere in the output,
    // whether from the script literal or from the button's own text node.
    expect(result).not.toContain('</script><script>');
    // The script literal must instead carry the escaped, XSS-safe form
    // (only `<` needs escaping to prevent a closing-tag match; `\x3c`
    // decodes back to '<' at JS runtime, so the string value round-trips).
    expect(result).toContain("shareLabel: '\\x3c/script>\\x3cscript>alert(1)\\x3c/script>'");
  });

  it('escapes a lone carriage return in the patched value instead of emitting a raw line terminator', () => {
    const content = { 'dynamic.share-label': { fr: 'a\rb' } };
    const result = renderHtmlForLanguage(stateBoundHtml, content, 'fr', 'fr');
    const scriptText = cheerio.load(result)('script[type="text/x-dc"]').text();

    // A bare CR is a JS LineTerminator: unescaped, it breaks the whole block.
    expect(scriptText).toContain("shareLabel: 'a\\nb'");
    expect(scriptText).not.toContain('\r');
  });

  it('does not patch a longer identifier that merely ends with the state key name', () => {
    const html = `<html><body>
    <button data-edit="dynamic.share-label" data-edit-state="shareLabel">{{ shareLabel }}</button>
    <script type="text/x-dc">
class Component extends DCLogic {
  state = { shareLabel: 'Share this card', myshareLabel: 'Share this card' };
}
    </script>
  </body></html>`;
    const content = { 'dynamic.share-label': { fr: 'Partager cette carte' } };
    const result = renderHtmlForLanguage(html, content, 'fr', 'fr');

    expect(result).toContain("shareLabel: 'Partager cette carte'");
    expect(result).toContain("myshareLabel: 'Share this card'");
  });
});

describe('generateSite', () => {
  let sourceDir: string;
  let outParent: string;
  let outDir: string;

  beforeEach(async () => {
    sourceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-src-'));
    outParent = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-out-'));
    outDir = path.join(outParent, 'dist');
    await fs.writeFile(
      path.join(sourceDir, 'index.html'),
      `<html><body><h1 data-edit="hero.title">placeholder</h1></body></html>`,
      'utf-8'
    );
  });

  afterEach(async () => {
    await fs.rm(sourceDir, { recursive: true, force: true });
    await fs.rm(outParent, { recursive: true, force: true });
  });

  it('writes the default language at the output root and other languages in subfolders', async () => {
    const content = { 'hero.title': { fr: 'Bienvenue', en: 'Welcome' } };
    await generateSite({ sourceDir, outDir, content, languages: ['fr', 'en'], defaultLanguage: 'fr' });

    const rootHtml = await fs.readFile(path.join(outDir, 'index.html'), 'utf-8');
    expect(rootHtml).toContain('Bienvenue');

    const enHtml = await fs.readFile(path.join(outDir, 'en', 'index.html'), 'utf-8');
    expect(enHtml).toContain('Welcome');
  });

  it('injects a language switcher only when more than one language is configured', async () => {
    await generateSite({
      sourceDir,
      outDir,
      content: { 'hero.title': { fr: 'Bienvenue' } },
      languages: ['fr'],
      defaultLanguage: 'fr',
    });
    const singleLangHtml = await fs.readFile(path.join(outDir, 'index.html'), 'utf-8');
    expect(singleLangHtml).not.toContain('data-cmstatic-lang-switcher');

    await generateSite({
      sourceDir,
      outDir,
      content: { 'hero.title': { fr: 'Bienvenue', en: 'Welcome' } },
      languages: ['fr', 'en'],
      defaultLanguage: 'fr',
    });
    const multiLangHtml = await fs.readFile(path.join(outDir, 'index.html'), 'utf-8');
    expect(multiLangHtml).toContain('data-cmstatic-lang-switcher');
  });

  it('copies assetsDir into outDir/assets/ exactly once, not per language', async () => {
    const assetsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-assets-'));
    try {
      await fs.writeFile(path.join(assetsDir, 'logo.png'), 'fake-png-bytes', 'utf-8');

      await generateSite({
        sourceDir,
        outDir,
        content: { 'hero.title': { fr: 'Bienvenue', en: 'Welcome' } },
        languages: ['fr', 'en'],
        defaultLanguage: 'fr',
        assetsDir,
      });

      const rootAsset = await fs.readFile(path.join(outDir, 'assets', 'logo.png'), 'utf-8');
      expect(rootAsset).toBe('fake-png-bytes');

      await expect(fs.access(path.join(outDir, 'en', 'assets', 'logo.png'))).rejects.toThrow();
    } finally {
      await fs.rm(assetsDir, { recursive: true, force: true });
    }
  });

  it('points the language switcher on non-index pages at the corresponding page, not the home page', async () => {
    await fs.writeFile(
      path.join(sourceDir, 'about.html'),
      `<html><body><h1 data-edit="about.title">placeholder</h1></body></html>`,
      'utf-8'
    );

    await generateSite({
      sourceDir,
      outDir,
      content: {
        'hero.title': { fr: 'Bienvenue', en: 'Welcome' },
        'about.title': { fr: 'A propos', en: 'About' },
      },
      languages: ['fr', 'en'],
      defaultLanguage: 'fr',
    });

    const defaultAboutHtml = await fs.readFile(path.join(outDir, 'about.html'), 'utf-8');
    const $default = cheerio.load(defaultAboutHtml);
    expect($default('nav[data-cmstatic-lang-switcher] a[href="/about.html"]').length).toBe(1);
    expect($default('nav[data-cmstatic-lang-switcher] a[href="/en/about.html"]').length).toBe(1);
    expect($default('nav[data-cmstatic-lang-switcher] a[href="/index.html"]').length).toBe(0);
    expect($default('nav[data-cmstatic-lang-switcher] a[href="/en/index.html"]').length).toBe(0);

    const enAboutHtml = await fs.readFile(path.join(outDir, 'en', 'about.html'), 'utf-8');
    const $en = cheerio.load(enAboutHtml);
    expect($en('nav[data-cmstatic-lang-switcher] a[href="/about.html"]').length).toBe(1);
    expect($en('nav[data-cmstatic-lang-switcher] a[href="/en/about.html"]').length).toBe(1);
  });

  it('patches the state-bound script independently per language', async () => {
    await fs.writeFile(
      path.join(sourceDir, 'index.html'),
      `<html><body>
        <h1 data-edit="hero.title">placeholder</h1>
        <button data-edit="dynamic.share-label" data-edit-state="shareLabel">{{ shareLabel }}</button>
        <script type="text/x-dc">
class Component extends DCLogic {
  state = { shareLabel: 'Share this card' };
  renderVals() { return { shareLabel: this.state.shareLabel }; }
}
        </script>
      </body></html>`,
      'utf-8'
    );

    await generateSite({
      sourceDir,
      outDir,
      content: {
        'hero.title': { fr: 'Bienvenue', en: 'Welcome' },
        'dynamic.share-label': { fr: 'Partager', en: 'Share' },
      },
      languages: ['fr', 'en'],
      defaultLanguage: 'fr',
    });

    const frHtml = await fs.readFile(path.join(outDir, 'index.html'), 'utf-8');
    expect(frHtml).toContain("shareLabel: 'Partager'");

    const enHtml = await fs.readFile(path.join(outDir, 'en', 'index.html'), 'utf-8');
    expect(enHtml).toContain("shareLabel: 'Share'");
  });
});

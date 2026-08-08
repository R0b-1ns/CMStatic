import * as cheerio from 'cheerio';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ContentMap, LangCode } from '../types/project';
import { SHARED_IMAGE_KEY } from '../config/constants';

// Editor-only scripts (e.g. the future editable.js) are never present in
// source/ HTML — they are injected client-side into a preview iframe only —
// so there is intentionally no script-stripping logic in this function.
export function renderHtmlForLanguage(
  html: string,
  content: ContentMap,
  lang: LangCode,
  defaultLanguage: LangCode
): string {
  const $ = cheerio.load(html);

  $('[data-edit]').each((_, el) => {
    const key = $(el).attr('data-edit');
    if (!key) return;
    if (!(key in content)) {
      // Key entirely absent from content (e.g. new markup added after the
      // initial scan): leave the existing text untouched, just strip the
      // attribute. Never blank an element for a key we know nothing about.
      $(el).removeAttr('data-edit');
      return;
    }
    const entry = content[key];
    const value = entry[lang] || entry[defaultLanguage] || '';
    $(el).text(value);
    $(el).removeAttr('data-edit');
  });

  $('[data-edit-img]').each((_, el) => {
    const key = $(el).attr('data-edit-img');
    if (!key) return;
    if (!(key in content)) {
      // Same rule as above: an entirely missing key must never blank out an
      // existing src/background-image.
      $(el).removeAttr('data-edit-img');
      return;
    }
    const entry = content[key];
    const src = entry[lang] || entry[SHARED_IMAGE_KEY] || entry[defaultLanguage] || '';
    if ($(el).is('img')) {
      $(el).attr('src', src);
    } else {
      const existingStyle = $(el).attr('style') ?? '';
      const withoutBg = existingStyle.replace(/background-image:\s*url\([^)]*\);?/gi, '').trim();
      $(el).attr('style', `${withoutBg} background-image: url("${src}");`.trim());
    }
    $(el).removeAttr('data-edit-img');
  });

  return $.html();
}

export interface GenerateSiteOptions {
  sourceDir: string;
  outDir: string;
  content: ContentMap;
  languages: LangCode[];
  defaultLanguage: LangCode;
  /** Optional source directory of client-uploaded assets, copied once into outDir/assets/. */
  assetsDir?: string;
}

async function walkHtmlFiles(dir: string, base = dir): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walkHtmlFiles(full, base)));
    } else if (entry.name.endsWith('.html')) {
      files.push(path.relative(base, full));
    }
  }
  return files;
}

function injectLanguageSwitcher(
  html: string,
  languages: LangCode[],
  currentLang: LangCode,
  defaultLanguage: LangCode,
  relFile: string
): string {
  if (languages.length < 2) return html;
  const $ = cheerio.load(html);
  // Normalize to forward slashes for URL paths regardless of OS path.sep.
  const urlPath = relFile.split(path.sep).join('/');
  const links = languages
    .map((lang) => {
      const href = lang === defaultLanguage ? `/${urlPath}` : `/${lang}/${urlPath}`;
      const active = lang === currentLang ? ' data-active="true"' : '';
      return `<a href="${href}"${active}>${lang.toUpperCase()}</a>`;
    })
    .join('');
  $('body').prepend(`<nav data-cmstatic-lang-switcher>${links}</nav>`);
  return $.html();
}

export async function generateSite(options: GenerateSiteOptions): Promise<void> {
  const { sourceDir, outDir, content, languages, defaultLanguage, assetsDir } = options;
  await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(outDir, { recursive: true });

  const htmlFiles = await walkHtmlFiles(sourceDir);

  for (const lang of languages) {
    const langDir = lang === defaultLanguage ? outDir : path.join(outDir, lang);
    await fs.cp(sourceDir, langDir, { recursive: true });

    for (const relFile of htmlFiles) {
      const rawHtml = await fs.readFile(path.join(sourceDir, relFile), 'utf-8');
      let rendered = renderHtmlForLanguage(rawHtml, content, lang, defaultLanguage);
      rendered = injectLanguageSwitcher(rendered, languages, lang, defaultLanguage, relFile);
      await fs.writeFile(path.join(langDir, relFile), rendered, 'utf-8');
    }
  }

  // Client-uploaded assets are referenced via root-relative /assets/... URLs
  // and are copied exactly once into outDir/assets/, not duplicated into
  // every per-language subfolder, so /assets/... resolves correctly
  // regardless of which language subfolder the current page lives in.
  if (assetsDir) {
    await fs.cp(assetsDir, path.join(outDir, 'assets'), { recursive: true });
  }
}

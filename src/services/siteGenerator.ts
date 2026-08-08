import * as cheerio from 'cheerio';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ContentMap, LangCode } from '../types/project';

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
    const entry = content[key] ?? {};
    const value = entry[lang] || entry[defaultLanguage] || '';
    $(el).text(value);
    $(el).removeAttr('data-edit');
  });

  $('[data-edit-img]').each((_, el) => {
    const key = $(el).attr('data-edit-img');
    if (!key) return;
    const entry = content[key] ?? {};
    const src = entry[lang] || entry.shared || entry[defaultLanguage] || '';
    if ($(el).is('img')) {
      $(el).attr('src', src);
    } else {
      const existingStyle = $(el).attr('style') ?? '';
      const withoutBg = existingStyle.replace(/background-image:\s*url\([^)]*\);?/i, '').trim();
      $(el).attr('style', `${withoutBg} background-image: url(${src});`.trim());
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
  defaultLanguage: LangCode
): string {
  if (languages.length < 2) return html;
  const $ = cheerio.load(html);
  const links = languages
    .map((lang) => {
      const href = lang === defaultLanguage ? '/index.html' : `/${lang}/index.html`;
      const active = lang === currentLang ? ' data-active="true"' : '';
      return `<a href="${href}"${active}>${lang.toUpperCase()}</a>`;
    })
    .join('');
  $('body').prepend(`<nav data-cmstatic-lang-switcher>${links}</nav>`);
  return $.html();
}

export async function generateSite(options: GenerateSiteOptions): Promise<void> {
  const { sourceDir, outDir, content, languages, defaultLanguage } = options;
  await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(outDir, { recursive: true });

  const htmlFiles = await walkHtmlFiles(sourceDir);

  for (const lang of languages) {
    const langDir = lang === defaultLanguage ? outDir : path.join(outDir, lang);
    await fs.cp(sourceDir, langDir, { recursive: true });

    for (const relFile of htmlFiles) {
      const rawHtml = await fs.readFile(path.join(sourceDir, relFile), 'utf-8');
      let rendered = renderHtmlForLanguage(rawHtml, content, lang, defaultLanguage);
      rendered = injectLanguageSwitcher(rendered, languages, lang, defaultLanguage);
      await fs.writeFile(path.join(langDir, relFile), rendered, 'utf-8');
    }
  }
}

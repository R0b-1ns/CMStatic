import * as cheerio from 'cheerio';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ContentMap, LangCode } from '../types/project';
import { SHARED_IMAGE_KEY } from '../config/constants';
import { readStateLiteral, escapeRegex } from './stateBindingService';

function escapeJsStringLiteral(s: string, quote: string): string {
  const escaped = s
    .replace(/\\/g, '\\\\')
    // A lone CR is a JS LineTerminator too: leaving it raw inside a string
    // literal breaks the enclosing <script type="text/x-dc"> block's syntax.
    .replace(/\r\n|\r|\n/g, '\\n')
    // Neutralize `<` so a value containing `</script>` can never prematurely
    // close the surrounding <script type="text/x-dc"> element when cheerio
    // serializes this text back out raw (cheerio does not HTML-entity-encode
    // script element text, matching browser <script> parsing semantics).
    // \x3c is a standard JS string hex escape that decodes back to '<' at
    // runtime, so the resulting JS string value is unaffected.
    .replace(/</g, '\\x3c')
    // U+2028/U+2029 are illegal unescaped inside a JS string literal in some
    // parsing contexts; escape them defensively too. Written as \u escapes
    // (not raw characters) since a literal U+2028/U+2029 inside a regex
    // literal is itself treated as a line terminator and breaks the source.
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return escaped.split(quote).join(`\\${quote}`);
}

function patchStateBoundScript($: ReturnType<typeof cheerio.load>, jsKey: string, newValue: string): void {
  const match = readStateLiteral($, jsKey);
  if (!match) return;

  const script = $('script[type="text/x-dc"]').eq(match.scriptIndex);
  const scriptText = script.text();
  // `\b` mirrors readStateLiteral's own anchoring, so the patcher can never
  // rewrite a longer identifier that merely ends with this key's name.
  const pattern = new RegExp(`(\\b${escapeRegex(jsKey)}\\s*:\\s*)(['"])${escapeRegex(match.literal)}\\2`, 'g');
  const patched = scriptText.replace(
    pattern,
    (_full, prefix: string, quote: string) => `${prefix}${quote}${escapeJsStringLiteral(newValue, quote)}${quote}`
  );
  script.text(patched);
}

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
    const stateKey = $(el).attr('data-edit-state');
    if (!key) return;
    if (!(key in content)) {
      // Key entirely absent from content (e.g. new markup added after the
      // initial scan): leave the existing text untouched, just strip the
      // attribute. Never blank an element for a key we know nothing about.
      $(el).removeAttr('data-edit');
      if (stateKey) $(el).removeAttr('data-edit-state');
      return;
    }
    const entry = content[key];
    const value = entry[lang] || entry[defaultLanguage] || '';
    $(el).text(value);
    if (stateKey) {
      patchStateBoundScript($, stateKey, value);
      $(el).removeAttr('data-edit-state');
    }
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

/**
 * Rewrites a root-relative URL (leading "/", not "//") to be prefixed with
 * the preview's own base path, so it resolves back through the preview
 * route's static-serving branch instead of jumping to the CMStatic app's
 * actual domain root. Relative URLs (no leading slash), protocol-relative
 * ("//...") URLs, and absolute (http://...) URLs are left untouched.
 */
function prefixRootRelative(url: string, previewBasePath: string): string {
  if (!url || !url.startsWith('/') || url.startsWith('//')) return url;
  return `${previewBasePath}${url}`;
}

function rewriteRootRelativeReferences(
  $: ReturnType<typeof cheerio.load>,
  previewBasePath: string
): void {
  $('link[href]').each((_, el) => {
    const value = $(el).attr('href');
    if (value) $(el).attr('href', prefixRootRelative(value, previewBasePath));
  });
  $('script[src]').each((_, el) => {
    const value = $(el).attr('src');
    if (value) $(el).attr('src', prefixRootRelative(value, previewBasePath));
  });
  $('img[src]').each((_, el) => {
    const value = $(el).attr('src');
    if (value) $(el).attr('src', prefixRootRelative(value, previewBasePath));
  });
  $('a[href]').each((_, el) => {
    const value = $(el).attr('href');
    if (value) $(el).attr('href', prefixRootRelative(value, previewBasePath));
  });
  $('[style*="background-image"]').each((_, el) => {
    const style = $(el).attr('style') ?? '';
    const rewritten = style.replace(
      /background-image:\s*url\((['"]?)([^)'"]*)\1\)/gi,
      (_match, quote: string, url: string) =>
        `background-image: url(${quote}${prefixRootRelative(url, previewBasePath)}${quote})`
    );
    $(el).attr('style', rewritten);
  });
}

/**
 * Renders one page for the live-editing preview iframe: same text/image
 * substitution as `renderHtmlForLanguage`, but keeps the `data-edit`/
 * `data-edit-img` attributes (the injected editor script needs them to find
 * editable elements) and rewrites root-relative asset/link references to
 * resolve back through the preview route's own base path, since the preview
 * is served from a nested path rather than the site's real domain root.
 */
export function renderPreviewHtml(
  html: string,
  content: ContentMap,
  lang: LangCode,
  defaultLanguage: LangCode,
  previewBasePath: string
): string {
  const $ = cheerio.load(html);

  rewriteRootRelativeReferences($, previewBasePath);

  $('[data-edit]').each((_, el) => {
    const key = $(el).attr('data-edit');
    const stateKey = $(el).attr('data-edit-state');
    if (!key || !(key in content)) {
      if (stateKey) $(el).removeAttr('data-edit-state');
      return;
    }
    const entry = content[key];
    const value = entry[lang] || entry[defaultLanguage] || '';
    $(el).text(value);
    if (stateKey) {
      patchStateBoundScript($, stateKey, value);
      $(el).removeAttr('data-edit-state');
    }
  });

  $('[data-edit-img]').each((_, el) => {
    const key = $(el).attr('data-edit-img');
    if (!key || !(key in content)) return;
    const entry = content[key];
    const rawSrc = entry[lang] || entry[SHARED_IMAGE_KEY] || entry[defaultLanguage] || '';
    const src = prefixRootRelative(rawSrc, previewBasePath);
    if ($(el).is('img')) {
      $(el).attr('src', src);
    } else {
      const existingStyle = $(el).attr('style') ?? '';
      const withoutBg = existingStyle.replace(/background-image:\s*url\([^)]*\);?/gi, '').trim();
      $(el).attr('style', `${withoutBg} background-image: url("${src}");`.trim());
    }
  });

  return $.html();
}

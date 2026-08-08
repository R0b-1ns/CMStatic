import * as cheerio from 'cheerio';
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

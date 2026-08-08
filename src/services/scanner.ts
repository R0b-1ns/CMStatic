import * as cheerio from 'cheerio';
import type { ContentMap } from '../types/project';

export interface ScanResult {
  content: ContentMap;
  textKeys: string[];
  imageKeys: string[];
}

export function scanHtml(html: string, defaultLanguage: string): ScanResult {
  const $ = cheerio.load(html);
  const content: ContentMap = {};
  const textKeys: string[] = [];
  const imageKeys: string[] = [];

  $('[data-edit]').each((_, el) => {
    const key = $(el).attr('data-edit');
    if (!key) return;
    textKeys.push(key);
    content[key] = { [defaultLanguage]: $(el).text().trim() };
  });

  $('[data-edit-img]').each((_, el) => {
    const key = $(el).attr('data-edit-img');
    if (!key) return;
    imageKeys.push(key);
    const src = $(el).is('img') ? ($(el).attr('src') ?? '') : '';
    content[key] = { shared: src };
  });

  return { content, textKeys, imageKeys };
}

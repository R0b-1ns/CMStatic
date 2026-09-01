import * as cheerio from 'cheerio';
import type { ContentMap } from '../types/project';
import { SHARED_IMAGE_KEY } from '../config/constants';
import { readStateLiteral } from './stateBindingService';

const BACKGROUND_IMAGE_URL_RE = /background-image:\s*url\((['"]?)([^)'"]*)\1\)/i;

/**
 * NOTE on ContentMap key classification: a `content.json` produced here cannot
 * distinguish an image key from a text key by shape alone — both `textKeys`
 * and `imageKeys` entries are stored as the same `Record<string, string>`
 * shape in `ContentMap`. A future editor UI that needs to render a text field
 * vs. an image upload control must re-run `scanHtml` against `source/` (or
 * otherwise persist `textKeys`/`imageKeys` from a scan) to classify each key —
 * `ContentMap` alone is insufficient for that purpose.
 */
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
    const stateKey = $(el).attr('data-edit-state');
    const value = stateKey ? (readStateLiteral($, stateKey)?.literal ?? '') : $(el).text().trim();
    content[key] = { [defaultLanguage]: value };
  });

  $('[data-edit-img]').each((_, el) => {
    const key = $(el).attr('data-edit-img');
    if (!key) return;
    imageKeys.push(key);
    let src: string;
    if ($(el).is('img')) {
      src = $(el).attr('src') ?? '';
    } else {
      const style = $(el).attr('style') ?? '';
      const match = style.match(BACKGROUND_IMAGE_URL_RE);
      src = match ? match[2] : '';
    }
    content[key] = { [SHARED_IMAGE_KEY]: src };
  });

  return { content, textKeys, imageKeys };
}

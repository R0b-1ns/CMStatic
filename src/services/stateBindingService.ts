import * as cheerio from 'cheerio';

const DC_SCRIPT_SELECTOR = 'script[type="text/x-dc"]';
const DC_LOGIC_CLASS_RE = /class\s+\w+\s+extends\s+DCLogic\b/;

export function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractBalancedBraceBlock(text: string, openBraceIndex: number): string | null {
  if (text[openBraceIndex] !== '{') return null;
  let depth = 0;
  let inString: '"' | "'" | null = null;
  for (let i = openBraceIndex; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === inString) inString = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = ch;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return text.slice(openBraceIndex, i + 1);
    }
  }
  return null;
}

export function extractBlockAfter(text: string, marker: RegExp): string | null {
  const markerMatch = marker.exec(text);
  if (!markerMatch) return null;
  const openBraceIndex = markerMatch.index + markerMatch[0].length - 1;
  return extractBalancedBraceBlock(text, openBraceIndex);
}

/**
 * Decode a raw JS string-literal body (the source text between the quotes)
 * into the actual runtime string value. Mirrors JS's own escape rules,
 * including its fallback of "unknown escape → the escaped character itself"
 * (so `\'` → `'`, `\\` → `\`, `\q` → `q`).
 */
function decodeJsStringLiteral(raw: string): string {
  return raw.replace(/\\(u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)/g, (_m, esc: string) => {
    if (esc[0] === 'u') return String.fromCharCode(parseInt(esc.slice(1), 16));
    if (esc[0] === 'x') return String.fromCharCode(parseInt(esc.slice(1), 16));
    switch (esc) {
      case 'n': return '\n';
      case 'r': return '\r';
      case 't': return '\t';
      case 'b': return '\b';
      case 'f': return '\f';
      case 'v': return '\v';
      case '0': return '\0';
      default: return esc; // covers \\, \', \", \`, and any other escaped char — JS's own fallback rule
    }
  });
}

function extractStringLiteral(objectBlock: string, key: string): { literal: string; value: string } | null {
  const re = new RegExp(`\\b${escapeRegex(key)}\\s*:\\s*(['"])((?:(?!\\1)[^\\\\]|\\\\.)*)\\1\\s*(?=,|\\})`);
  const match = re.exec(objectBlock);
  if (!match) return null;
  return { literal: match[2], value: decodeJsStringLiteral(match[2]) };
}

export interface StateLiteralMatch {
  scriptIndex: number;
  /** Raw source text between the quotes, escapes intact — for regex-matching the script source. */
  literal: string;
  /** Decoded runtime value of the literal — for seeding CMS content. */
  value: string;
}

export function readStateLiteral($: cheerio.CheerioAPI, key: string): StateLiteralMatch | null {
  const matches: StateLiteralMatch[] = [];

  $(DC_SCRIPT_SELECTOR).each((i, el) => {
    const scriptText = $(el).text();
    if (!DC_LOGIC_CLASS_RE.test(scriptText)) return;

    const stateBlock = extractBlockAfter(scriptText, /state\s*=\s*\{/);
    if (!stateBlock) return;

    const found = extractStringLiteral(stateBlock, key);
    if (!found) return;

    matches.push({ scriptIndex: i, literal: found.literal, value: found.value });
  });

  return matches.length === 1 ? matches[0] : null;
}

function isPassthroughInRenderVals(scriptText: string, key: string): boolean {
  const renderValsBody = extractBlockAfter(scriptText, /renderVals\s*\([^)]*\)\s*\{/);
  if (!renderValsBody) return false;
  const passthroughRe = new RegExp(`\\b${escapeRegex(key)}\\s*:\\s*this\\.state\\.${escapeRegex(key)}\\b`);
  return passthroughRe.test(renderValsBody);
}

function isCustomElementOrInsideOne(target: cheerio.Cheerio<any>): boolean {
  let current = target;
  while (current.length > 0) {
    const tagName = current.prop('tagName');
    if (typeof tagName === 'string' && tagName.includes('-') && tagName !== 'X-DC') return true;
    current = current.parent();
  }
  return false;
}

function toKebabCase(camel: string): string {
  return camel.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
}

export function tagStateBoundText(html: string): string {
  const $ = cheerio.load(html);
  let taggedCount = 0;
  const existingKeys = new Set<string>(
    $('[data-edit]')
      .map((_, el) => $(el).attr('data-edit'))
      .get()
      .filter((k): k is string => !!k)
  );

  $(DC_SCRIPT_SELECTOR).each((_, scriptEl) => {
    const scriptText = $(scriptEl).text();
    if (!DC_LOGIC_CLASS_RE.test(scriptText)) return;

    const stateBlock = extractBlockAfter(scriptText, /state\s*=\s*\{/);
    if (!stateBlock) return;

    const literalRe = /(\w+)\s*:\s*(['"])((?:(?!\2)[^\\]|\\.)*)\2\s*(?=,|\})/g;
    let match: RegExpExecArray | null;
    while ((match = literalRe.exec(stateBlock)) !== null) {
      const key = match[1];
      const literalValue = match[3];
      // An empty default is a strong signal the value is runtime-computed
      // (e.g. a ticking `clock: ''`), never a static CMS field. Publishing
      // such a key would blank the element on every render.
      if (literalValue === '') continue;
      if (!isPassthroughInRenderVals(scriptText, key)) continue;

      const placeholderRe = new RegExp(`^\\{\\{\\s*${escapeRegex(key)}\\s*\\}\\}$`);
      const candidates = $('body *').filter((_i, el) => {
        const $el = $(el);
        if ($el.is('script, style')) return false;
        if ($el.children().length > 0) return false;
        return placeholderRe.test($el.text().trim());
      });
      if (candidates.length !== 1) continue;

      const target = candidates.eq(0);
      if (target.attr('data-edit-state')) continue;
      if (isCustomElementOrInsideOne(target)) continue;
      // Never tag what the reader will later refuse: `readStateLiteral` requires
      // the key to resolve in exactly one script, so an ambiguous key would
      // produce a permanently dead CMS field (empty seed, no-op patch).
      if (!readStateLiteral($, key)) continue;

      let generatedKey = `dynamic.${toKebabCase(key)}`;
      let suffix = 2;
      while (existingKeys.has(generatedKey)) {
        generatedKey = `dynamic.${toKebabCase(key)}-${suffix}`;
        suffix++;
      }
      existingKeys.add(generatedKey);

      target.attr('data-edit', generatedKey);
      target.attr('data-edit-state', key);
      taggedCount++;
    }
  });

  // Nothing eligible: return the caller's exact input rather than cheerio's
  // re-serialization, so a document with no state-bound text is a true no-op
  // and staged source/ stays byte-identical to what was uploaded.
  if (taggedCount === 0) return html;

  return $.html();
}

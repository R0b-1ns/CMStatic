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

function extractStringLiteral(objectBlock: string, key: string): { literal: string } | null {
  const re = new RegExp(`\\b${escapeRegex(key)}\\s*:\\s*(['"])((?:(?!\\1)[^\\\\]|\\\\.)*)\\1\\s*(?=,|\\})`);
  const match = re.exec(objectBlock);
  return match ? { literal: match[2] } : null;
}

export interface StateLiteralMatch {
  scriptIndex: number;
  literal: string;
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

    matches.push({ scriptIndex: i, literal: found.literal });
  });

  return matches.length === 1 ? matches[0] : null;
}

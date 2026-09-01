import * as cheerio from 'cheerio';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { extractTags } from './anthropicClient';

export const EXTRACTION_SYSTEM_PROMPT = `You are preparing a static HTML website to be editable through CMStatic, a CMS that lets non-technical clients edit their own site's text and images.

Your task: add \`data-edit\` and \`data-edit-img\` attributes to the HTML file provided, following these exact rules. Do not change anything else — no restructuring, no rewriting of text, no touching CSS/JS, no reformatting of unrelated markup.

RULES:

1. Text elements: add \`data-edit="<key>"\` to any element whose visible text a non-technical client should be able to edit directly (headings, paragraphs, button labels, link text, short blurbs). Use the element's own existing text — do not translate or rewrite it. Be exhaustive about short static labels too, not just long-form text: field captions that sit next to a value (e.g. "EMAIL", "PHONE", "INSTAGRAM" before a contact value), section eyebrows, and badge/pill text are all real content a client would want to edit. Do not skip a text node just because it is short, all-caps, or reads like a UI caption rather than a full sentence.

2. Image elements: add \`data-edit-img="<key>"\` to:
   - any \`<img>\` tag whose image a client should be able to replace, OR
   - any element with an INLINE \`style="background-image: url(...)"\` (not a class-based background from an external stylesheet — if the image comes from an external CSS file, leave it alone, it cannot be made editable this way).

3. Key naming: short, dot-separated, lowercase keys describing the element's role and location on the page, e.g. \`hero.title\`, \`hero.subtitle\`, \`hero.image\`, \`about.text\`, \`contact.email\`, \`footer.copyright\`. Every key must be UNIQUE within this file. If an element looks like it's shared across pages (a header or footer), still give it a normal descriptive key — you only see one file at a time.

4. What NOT to mark:
   - Do not add \`data-edit\` to an element that contains OTHER tagged elements or interactive children (buttons, forms, nested links) — mark the innermost text-only element instead. Marking a container that mixes plain text with child elements flattens everything to plain text when a client edits it, destroying the nested structure.
   - Do not mark \`<script>\`, \`<style>\`, \`<meta>\`, \`<title>\`, or purely structural/layout wrapper elements with no direct text of their own.
   - Do not mark purely decorative images (icons, dividers) unless they are genuinely content a client would want to swap (a logo, a hero photo, a team photo) — use judgment.
   - For a \`<nav>\`, don't tag the whole block as one — if each link's label should be independently editable, mark each link's text individually with its own distinct key.
   - Do not tag a custom element (any tag name containing a hyphen, e.g. \`<x-import>\`, \`<x-widget>\`) or anything nested inside one, and do not tag an element carrying a \`component-from-global-scope\` (or similar third-party-component) attribute. These are rendered by an external JS bundle that can replace or regenerate the node at runtime, silently breaking the edit binding — leave that content untagged rather than mark something that will not actually work.
   - Do not tag an element whose visible text is, or contains, a templating/binding expression such as \`{{ someVariable }}\` (mustache/handlebars-style, or any similar \`{{ }}\`/\`{% %}\` syntax). That is not static content — it is a placeholder the page's own JavaScript fills in at runtime from component state, so overwriting it would either get silently replaced again on the next render or require you to also edit the surrounding \`<script>\` to keep it consistent, which rule 5 forbids. Leave it untagged even if it looks like an obvious editable label (e.g. a button whose only content is \`{{ shareLabel }}\`).

5. Do not change any attribute other than adding \`data-edit\`/\`data-edit-img\`. Do not change tag structure, class names, ids, or any existing attribute. Do not touch the visible text content of any element.

OUTPUT: return ONLY the complete modified HTML file, unchanged except for the added attributes. Do not wrap it in markdown code fences. Do not add any explanation, commentary, or list of keys before or after it. Your entire response must be the raw HTML, starting with \`<!doctype\` or \`<html\`.`;

export interface ExtractFileResult {
  file: string;
  status: 'ok' | 'error';
  error?: string;
}

export interface ExtractResult {
  files: ExtractFileResult[];
}

const FENCE_RE = /^```(?:html)?\s*\n([\s\S]*?)\n?```$/;

function stripMarkdownFence(text: string): string {
  const trimmed = text.trim();
  const match = trimmed.match(FENCE_RE);
  return match ? match[1].trim() : trimmed;
}

function normalizeVisibleText(html: string): string {
  return cheerio
    .load(html)('body')
    .text()
    .replace(/\s+/g, ' ')
    .trim();
}

// Duck-typed rather than `instanceof Anthropic.RateLimitError`: this module
// never imports the SDK directly (only anthropicClient.ts does), so error
// classification here stays SDK-agnostic and easy to test with plain thrown
// objects.
function describeApiError(err: unknown): string {
  const e = err as { status?: unknown; message?: unknown };
  if (e?.status === 429) return 'AI request failed (rate limited)';
  if (typeof e?.status === 'number') return `AI request failed (HTTP ${e.status})`;
  return 'AI request failed';
}

async function extractOneFile(stagingDir: string, relFile: string, apiKey: string): Promise<ExtractFileResult> {
  const filePath = path.join(stagingDir, relFile);

  let original: string;
  try {
    original = await fs.readFile(filePath, 'utf-8');
  } catch {
    return { file: relFile, status: 'error', error: 'Could not read file' };
  }

  let rawResponse: string;
  try {
    rawResponse = await extractTags(original, EXTRACTION_SYSTEM_PROMPT, apiKey);
  } catch (err) {
    console.error(`AI extraction failed for ${relFile}:`, err);
    return { file: relFile, status: 'error', error: describeApiError(err) };
  }

  const modified = stripMarkdownFence(rawResponse);

  let originalText: string;
  let modifiedText: string;
  try {
    originalText = normalizeVisibleText(original);
    modifiedText = normalizeVisibleText(modified);
  } catch {
    return { file: relFile, status: 'error', error: 'AI response was not valid HTML' };
  }

  if (originalText !== modifiedText) {
    return { file: relFile, status: 'error', error: 'AI response changed the visible text — discarded' };
  }

  await fs.writeFile(filePath, modified, 'utf-8');
  return { file: relFile, status: 'ok' };
}

export async function extractTagsInStaging(
  stagingDir: string,
  htmlFiles: string[],
  apiKey: string
): Promise<ExtractResult> {
  const files: ExtractFileResult[] = [];
  for (const relFile of htmlFiles) {
    files.push(await extractOneFile(stagingDir, relFile, apiKey));
  }
  return { files };
}

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

vi.mock('../../src/services/anthropicClient', () => ({
  extractTags: vi.fn(),
}));
import { extractTags } from '../../src/services/anthropicClient';
import { extractTagsInStaging, EXTRACTION_SYSTEM_PROMPT } from '../../src/services/aiTagService';

let stagingDir: string;

beforeEach(async () => {
  stagingDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-ai-tag-'));
  vi.mocked(extractTags).mockReset();
});

afterEach(async () => {
  await fs.rm(stagingDir, { recursive: true, force: true });
});

describe('EXTRACTION_SYSTEM_PROMPT', () => {
  it('mentions both attribute names so a prompt-corrupting edit is caught immediately', () => {
    expect(EXTRACTION_SYSTEM_PROMPT).toContain('data-edit');
    expect(EXTRACTION_SYSTEM_PROMPT).toContain('data-edit-img');
  });

  it('tells the model to be exhaustive about short static labels, not just long-form text', () => {
    expect(EXTRACTION_SYSTEM_PROMPT).toMatch(/short/i);
    expect(EXTRACTION_SYSTEM_PROMPT).toMatch(/label/i);
  });

  it('tells the model not to tag custom elements or third-party component wrappers', () => {
    expect(EXTRACTION_SYSTEM_PROMPT).toMatch(/custom element/i);
    expect(EXTRACTION_SYSTEM_PROMPT).toContain('component-from-global-scope');
  });

  it('tells the model not to tag templated/binding expressions like {{ shareLabel }}', () => {
    expect(EXTRACTION_SYSTEM_PROMPT).toContain('{{ someVariable }}');
    expect(EXTRACTION_SYSTEM_PROMPT).toMatch(/rule 5/i);
  });
});

describe('extractTagsInStaging', () => {
  it('tags a valid file and overwrites it in staging', async () => {
    await fs.writeFile(path.join(stagingDir, 'index.html'), '<h1>Bienvenue</h1>', 'utf-8');
    vi.mocked(extractTags).mockResolvedValue('<h1 data-edit="hero.title">Bienvenue</h1>');

    const result = await extractTagsInStaging(stagingDir, ['index.html'], 'fake-key');

    expect(result.files).toEqual([{ file: 'index.html', status: 'ok' }]);
    const written = await fs.readFile(path.join(stagingDir, 'index.html'), 'utf-8');
    expect(written).toBe('<h1 data-edit="hero.title">Bienvenue</h1>');
  });

  it('strips a markdown code fence wrapped around the AI response', async () => {
    await fs.writeFile(path.join(stagingDir, 'index.html'), '<h1>Bienvenue</h1>', 'utf-8');
    vi.mocked(extractTags).mockResolvedValue(
      '```html\n<h1 data-edit="hero.title">Bienvenue</h1>\n```'
    );

    const result = await extractTagsInStaging(stagingDir, ['index.html'], 'fake-key');

    expect(result.files).toEqual([{ file: 'index.html', status: 'ok' }]);
    const written = await fs.readFile(path.join(stagingDir, 'index.html'), 'utf-8');
    expect(written).toBe('<h1 data-edit="hero.title">Bienvenue</h1>');
  });

  it('discards the AI response and keeps the original file when visible text changed', async () => {
    await fs.writeFile(path.join(stagingDir, 'index.html'), '<h1>Bienvenue</h1>', 'utf-8');
    vi.mocked(extractTags).mockResolvedValue('<h1 data-edit="hero.title">Welcome</h1>');

    const result = await extractTagsInStaging(stagingDir, ['index.html'], 'fake-key');

    expect(result.files).toEqual([
      { file: 'index.html', status: 'error', error: expect.stringMatching(/visible text/i) },
    ]);
    const kept = await fs.readFile(path.join(stagingDir, 'index.html'), 'utf-8');
    expect(kept).toBe('<h1>Bienvenue</h1>');
  });

  it('records a per-file error without stopping the batch when one call throws', async () => {
    await fs.writeFile(path.join(stagingDir, 'a.html'), '<h1>A</h1>', 'utf-8');
    await fs.writeFile(path.join(stagingDir, 'b.html'), '<h1>B</h1>', 'utf-8');
    vi.mocked(extractTags)
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce('<h1 data-edit="b.title">B</h1>');

    const result = await extractTagsInStaging(stagingDir, ['a.html', 'b.html'], 'fake-key');

    expect(result.files).toEqual([
      { file: 'a.html', status: 'error', error: expect.any(String) },
      { file: 'b.html', status: 'ok' },
    ]);
    expect(await fs.readFile(path.join(stagingDir, 'a.html'), 'utf-8')).toBe('<h1>A</h1>');
    expect(await fs.readFile(path.join(stagingDir, 'b.html'), 'utf-8')).toBe('<h1 data-edit="b.title">B</h1>');
  });

  it('records a per-file error without stopping the batch when a listed file is missing on disk', async () => {
    await fs.writeFile(path.join(stagingDir, 'b.html'), '<h1>B</h1>', 'utf-8');
    vi.mocked(extractTags).mockResolvedValue('<h1 data-edit="b.title">B</h1>');

    const result = await extractTagsInStaging(stagingDir, ['missing.html', 'b.html'], 'fake-key');

    expect(result.files).toEqual([
      { file: 'missing.html', status: 'error', error: expect.any(String) },
      { file: 'b.html', status: 'ok' },
    ]);
    expect(await fs.readFile(path.join(stagingDir, 'b.html'), 'utf-8')).toBe('<h1 data-edit="b.title">B</h1>');
  });

  it('reports a rate-limit error distinctly', async () => {
    await fs.writeFile(path.join(stagingDir, 'index.html'), '<h1>Bienvenue</h1>', 'utf-8');
    vi.mocked(extractTags).mockRejectedValue(Object.assign(new Error('too many requests'), { status: 429 }));

    const result = await extractTagsInStaging(stagingDir, ['index.html'], 'fake-key');

    expect(result.files[0]).toEqual({
      file: 'index.html',
      status: 'error',
      error: expect.stringMatching(/rate limited/i),
    });
  });
});

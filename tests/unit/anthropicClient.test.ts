import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockCreate = vi.fn();

vi.mock('@anthropic-ai/sdk', () => ({
  default: vi.fn().mockImplementation(() => ({
    messages: { create: mockCreate },
  })),
}));

import { extractTags } from '../../src/services/anthropicClient';

beforeEach(() => {
  mockCreate.mockReset();
});

describe('extractTags', () => {
  it('calls the Anthropic API with the haiku model and returns the text block', async () => {
    mockCreate.mockResolvedValue({ content: [{ type: 'text', text: '<html>tagged</html>' }] });

    const result = await extractTags('<html>raw</html>', 'system prompt', 'fake-key');

    expect(result).toBe('<html>tagged</html>');
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'claude-haiku-4-5',
        system: 'system prompt',
        messages: [{ role: 'user', content: '<html>raw</html>' }],
      })
    );
  });

  it('returns an empty string when the response has no text block', async () => {
    mockCreate.mockResolvedValue({ content: [{ type: 'other' }] });

    const result = await extractTags('<html></html>', 'system', 'fake-key');

    expect(result).toBe('');
  });

  it('sizes max_tokens off the input length, capped at 16000', async () => {
    mockCreate.mockResolvedValue({ content: [{ type: 'text', text: 'x' }] });

    const bigHtml = 'a'.repeat(60000); // 60000/3 + 2000 = 22000, above the 16000 cap
    await extractTags(bigHtml, 'system', 'fake-key');

    expect(mockCreate.mock.calls[0][0].max_tokens).toBe(16000);
  });

  it('does not clamp max_tokens for small input', async () => {
    mockCreate.mockResolvedValue({ content: [{ type: 'text', text: 'x' }] });

    const smallHtml = 'a'.repeat(300); // ceil(300/3) + 2000 = 2100
    await extractTags(smallHtml, 'system', 'fake-key');

    expect(mockCreate.mock.calls[0][0].max_tokens).toBe(2100);
  });
});

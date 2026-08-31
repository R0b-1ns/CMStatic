import Anthropic from '@anthropic-ai/sdk';

const MODEL = 'claude-haiku-4-5';
const MAX_TOKENS_CAP = 16000;
const MAX_TOKENS_MARGIN = 2000;

export async function extractTags(html: string, systemPrompt: string, apiKey: string): Promise<string> {
  const client = new Anthropic({ apiKey });
  const maxTokens = Math.min(MAX_TOKENS_CAP, Math.ceil(html.length / 3) + MAX_TOKENS_MARGIN);

  const response = await client.messages.create({
    model: MODEL,
    max_tokens: maxTokens,
    system: systemPrompt,
    messages: [{ role: 'user', content: html }],
  });

  const textBlock = response.content.find(
    (block): block is Anthropic.TextBlock => block.type === 'text'
  );
  return textBlock?.text ?? '';
}

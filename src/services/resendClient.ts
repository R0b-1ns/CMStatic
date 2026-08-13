import { Resend } from 'resend';

export class ResendApiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ResendApiError';
  }
}

export interface SendMagicLinkParams {
  apiKey: string;
  from: string;
  to: string;
  link: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export async function sendMagicLinkEmail(params: SendMagicLinkParams): Promise<void> {
  if (!params.apiKey) {
    throw new ResendApiError('Clé API Resend manquante');
  }

  const resend = new Resend(params.apiKey);
  const safeLink = escapeHtml(params.link);
  const result = await resend.emails.send({
    from: params.from,
    to: params.to,
    subject: 'Your login link',
    html: `<p>Click this link to log in: <a href="${safeLink}">${safeLink}</a></p><p>This link expires in 15 minutes.</p>`,
  });

  if (result.error) {
    throw new ResendApiError(`Échec de l'envoi de l'email via Resend : ${result.error.message}`);
  }
}

// src/services/resendClient.ts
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

export async function sendMagicLinkEmail(params: SendMagicLinkParams): Promise<void> {
  const resend = new Resend(params.apiKey);
  const result = await resend.emails.send({
    from: params.from,
    to: params.to,
    subject: 'Votre lien de connexion',
    html: `<p>Cliquez sur ce lien pour vous connecter : <a href="${params.link}">${params.link}</a></p><p>Ce lien expire dans 15 minutes.</p>`,
  });

  if (result.error) {
    throw new ResendApiError(`Échec de l'envoi de l'email via Resend : ${result.error.message}`);
  }
}

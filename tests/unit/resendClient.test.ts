import { describe, it, expect, vi, beforeEach } from 'vitest';

const sendMock = vi.fn();

vi.mock('resend', () => ({
  Resend: vi.fn().mockImplementation(() => ({
    emails: { send: sendMock },
  })),
}));

import { sendMagicLinkEmail, ResendApiError } from '../../src/services/resendClient';

describe('sendMagicLinkEmail', () => {
  beforeEach(() => {
    sendMock.mockReset();
  });

  it('sends an email containing the magic link and resolves when Resend succeeds', async () => {
    sendMock.mockResolvedValue({ data: { id: 'email-1' }, error: null });

    await expect(
      sendMagicLinkEmail({
        apiKey: 'key',
        from: 'no-reply@example.com',
        to: 'client@lebasilic.fr',
        link: 'https://example.com/edit/le-basilic/verify?token=abc',
      })
    ).resolves.toBeUndefined();

    expect(sendMock).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'client@lebasilic.fr', from: 'no-reply@example.com' })
    );
    expect(sendMock.mock.calls[0][0].html).toContain('https://example.com/edit/le-basilic/verify?token=abc');
  });

  it('throws a ResendApiError when Resend reports an error', async () => {
    sendMock.mockResolvedValue({ data: null, error: { message: 'Invalid API key' } });

    await expect(
      sendMagicLinkEmail({ apiKey: 'bad-key', from: 'no-reply@example.com', to: 'client@lebasilic.fr', link: 'https://example.com/x' })
    ).rejects.toThrow(ResendApiError);
  });

  it('throws a ResendApiError and never calls Resend when the API key is missing', async () => {
    await expect(
      sendMagicLinkEmail({ apiKey: '', from: 'no-reply@example.com', to: 'client@lebasilic.fr', link: 'https://example.com/x' })
    ).rejects.toThrow(ResendApiError);

    expect(sendMock).not.toHaveBeenCalled();
  });

  it('HTML-escapes special characters in the interpolated link', async () => {
    sendMock.mockResolvedValue({ data: { id: 'email-2' }, error: null });

    await sendMagicLinkEmail({
      apiKey: 'key',
      from: 'no-reply@example.com',
      to: 'client@lebasilic.fr',
      link: 'https://example.com/edit/le-basilic/verify?token=abc&x=1',
    });

    expect(sendMock.mock.calls[0][0].html).toContain('token=abc&amp;x=1');
    expect(sendMock.mock.calls[0][0].html).not.toContain('token=abc&x=1');
  });
});

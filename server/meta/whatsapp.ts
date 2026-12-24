import type { CloudflareWhatsAppStatus, MetaWhatsAppSendResult } from '../../src/types.ts';
import { getMetaEnvConfig, SAFE_META_ID_RE, SAFE_PHONE_RE } from './config.ts';
import { metaGraphFetch } from './graphClient.ts';

export async function sendWhatsAppCloudMessage(
  input: {
    phoneNumberId?: string;
    to: string;
    mode?: 'text' | 'template';
    body?: string;
    templateName?: string;
    languageCode?: string;
  },
  cfWhatsApp?: CloudflareWhatsAppStatus | null,
): Promise<MetaWhatsAppSendResult> {
  const cfg = getMetaEnvConfig(cfWhatsApp);
  if (!cfg.accessToken) {
    throw new Error('META_ACCESS_TOKEN is not configured in Settings > Secrets.');
  }

  const phoneNumberId = String(input.phoneNumberId || cfg.waPhoneNumberId || '').trim();
  if (!SAFE_META_ID_RE.test(phoneNumberId)) {
    throw new Error(
      'Valid numeric WhatsApp Phone Number ID is required (META_WA_PHONE_NUMBER_ID or Cloudflare KV).',
    );
  }

  const to = String(input.to || '').replace(/\D/g, '');
  if (!SAFE_PHONE_RE.test(to)) {
    throw new Error('Recipient phone number must contain 7–16 digits with country code (E.164 digits).');
  }

  const mode = input.mode === 'template' ? 'template' : 'text';
  let payload: Record<string, unknown>;

  if (mode === 'template') {
    const templateName = String(input.templateName || 'hello_world').trim();
    if (!/^[a-z0-9_]{1,128}$/.test(templateName)) {
      throw new Error('Template name must contain lowercase letters, digits, or underscores.');
    }
    const languageCode = String(input.languageCode || 'en_US').trim();
    payload = {
      messaging_product: 'whatsapp',
      to,
      type: 'template',
      template: {
        name: templateName,
        language: { code: languageCode },
      },
    };
  } else {
    const textBody = String(input.body || '').trim();
    if (!textBody || textBody.length > 1024) {
      throw new Error('Message text must be 1–1024 characters.');
    }
    payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'text',
      text: { preview_url: false, body: textBody },
    };
  }

  const res = await metaGraphFetch<{
    contacts?: Array<{ wa_id?: string }>;
    messages?: Array<{ id?: string }>;
  }>(`/${phoneNumberId}/messages`, cfg.accessToken, {
    method: 'POST',
    body: payload,
  });

  if (!res.ok) {
    return {
      ok: false,
      phoneNumberId,
      to,
      error: res.error,
    };
  }

  return {
    ok: true,
    phoneNumberId,
    to,
    messageId: res.data?.messages?.[0]?.id,
    waId: res.data?.contacts?.[0]?.wa_id,
  };
}

// server/communications/providers.ts — communication provider probing and resolution
// Extracted from server/communications.ts (Phase 1: module separation)

import type { CommunicationProvider } from '../../src/types.ts';
import { envTruthy, emailSender } from './env.ts';
import { nowStamp } from '../db/connection.ts';
import { DEFAULT_COMMUNICATION_PROVIDERS } from '../db/state.ts';

async function probeResend(bearer: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch('https://api.resend.com/domains', {
      headers: { Authorization: `Bearer ${bearer}`, Accept: 'application/json' },
    });
    if (res.ok) return { ok: true };
    const body = await res.json().catch(() => ({}));
    return {
      ok: false,
      error: typeof body?.message === 'string' ? body.message : `Resend HTTP ${res.status}`,
    };
  } catch (err: any) {
    return { ok: false, error: err?.message ?? 'Unable to reach Resend API.' };
  }
}

async function probeMeta(bearer: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch('https://graph.facebook.com/v23.0/me?fields=id,name', {
      headers: { Authorization: `Bearer ${bearer}`, Accept: 'application/json' },
    });
    if (res.ok) return { ok: true };
    const body = await res.json().catch(() => ({}));
    return {
      ok: false,
      error: typeof body?.error?.message === 'string' ? body.error.message : `Meta Graph HTTP ${res.status}`,
    };
  } catch (err: any) {
    return { ok: false, error: err?.message ?? 'Unable to reach Meta Graph API.' };
  }
}

export async function resolveProviderStatus(
  provider: CommunicationProvider,
  env: Record<string, string | undefined>,
): Promise<CommunicationProvider> {
  const missing = provider.requires.filter((key) => !envTruthy(env[key]));

  const updated: CommunicationProvider = { ...provider };
  if (missing.length > 0) {
    updated.status = 'awaiting_configuration';
    updated.configured = false;
    updated.authenticated = false;
    updated.approved = false;
    updated.operational = false;
    updated.lastError = `Missing required credentials: ${missing.join(', ')}`;
    updated.lastErrorAt = nowStamp();
    return updated;
  }

  updated.configured = true;

  switch (provider.channel) {
    case 'email': {
      updated.senderIdentity = emailSender(env.SENDER_FROM, undefined, provider.senderIdentity);
      const result = await probeResend(env['RESEND_API_KEY']?.trim() ?? '');
      if (result.ok) {
        updated.status = 'authenticated';
        updated.authenticated = true;
        updated.operational = Boolean(updated.senderIdentity);
        updated.lastError = updated.operational ? undefined : 'Set SENDER_FROM before sending email.';
        updated.lastErrorAt = undefined;
      } else {
        updated.status = 'failed';
        updated.authenticated = false;
        updated.operational = false;
        updated.lastError = result.error ?? 'Resend provider check failed.';
        updated.lastErrorAt = nowStamp();
      }
      return updated;
    }
    case 'whatsapp': {
      const result = await probeMeta(env['META_ACCESS_TOKEN']?.trim() ?? '');
      if (result.ok) {
        updated.status = 'authenticated';
        updated.authenticated = true;
        updated.operational = true;
        updated.lastError = undefined;
        updated.lastErrorAt = undefined;
      } else {
        updated.status = 'failed';
        updated.authenticated = false;
        updated.operational = false;
        updated.lastError = result.error ?? 'Meta WhatsApp provider check failed.';
        updated.lastErrorAt = nowStamp();
      }
      return updated;
    }
    case 'sms':
    case 'voice': {
      updated.status = 'awaiting_configuration';
      updated.configured = true;
      updated.authenticated = false;
      updated.approved = false;
      updated.operational = false;
      updated.lastError =
        'Provider integration not yet implemented. Configure Twilio credentials and implement the channel adapter.';
      updated.lastErrorAt = nowStamp();
      return updated;
    }
  }
  return updated;
}

export async function resolveProviders(
  env: Record<string, string | undefined>,
): Promise<CommunicationProvider[]> {
  const providers = [...DEFAULT_COMMUNICATION_PROVIDERS];
  return Promise.all(providers.map((provider) => resolveProviderStatus(provider, env)));
}

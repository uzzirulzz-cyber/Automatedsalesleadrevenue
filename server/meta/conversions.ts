import crypto from 'node:crypto';
import type { CloudflareWhatsAppStatus, MetaCapiDispatchResult } from '../../src/types.ts';
import { ALLOWED_ACTION_SOURCES, ALLOWED_CAPI_EVENTS, getMetaEnvConfig, SAFE_META_ID_RE } from './config.ts';
import { metaGraphFetch, sha256Hex } from './graphClient.ts';

export async function sendMetaConversionsEvent(
  input: {
    datasetId?: string;
    eventName: string;
    value?: number;
    currency?: string;
    email?: string;
    phone?: string;
    externalId?: string;
    eventSourceUrl?: string;
    actionSource?: string;
    testEventCode?: string;
    /** Caller-supplied event_time (unix seconds). Defaults to now. */
    eventTime?: number;
    /** Caller-supplied custom_data merged into the event payload. */
    customData?: Record<string, unknown>;
    /** Meta lead_id added to user_data. */
    leadId?: string | number;
  },
  cfWhatsApp?: CloudflareWhatsAppStatus | null,
): Promise<MetaCapiDispatchResult> {
  const cfg = getMetaEnvConfig(cfWhatsApp);
  if (!cfg.accessToken) {
    throw new Error('META_ACCESS_TOKEN is not configured in Settings > Secrets.');
  }

  const datasetId = String(input.datasetId || cfg.datasetId || '').trim();
  if (!SAFE_META_ID_RE.test(datasetId)) {
    throw new Error(
      'Valid numeric Meta Dataset / Pixel ID is required (set META_DATASET_ID or enter Dataset ID).',
    );
  }

  const eventName = String(input.eventName || '').trim();
  if (!ALLOWED_CAPI_EVENTS.has(eventName)) {
    throw new Error(`Unsupported Conversions API event name "${eventName}".`);
  }

  const currency = String(input.currency || 'USD')
    .trim()
    .toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new Error('Currency must be a valid 3-letter ISO code (e.g., USD, PKR).');
  }

  const actionSource = ALLOWED_ACTION_SOURCES.has(String(input.actionSource || 'website'))
    ? String(input.actionSource || 'website')
    : 'website';

  const userData: Record<string, string[]> = {};
  if (input.email && input.email.trim()) {
    userData['em'] = [sha256Hex(input.email)];
  }
  if (input.phone && input.phone.replace(/\D/g, '')) {
    userData['ph'] = [sha256Hex(input.phone.replace(/\D/g, ''))];
  }
  if (input.externalId && input.externalId.trim()) {
    userData['external_id'] = [sha256Hex(input.externalId)];
  }

  const eventId = `pb-capi-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  if (input.leadId !== undefined && input.leadId !== null && input.leadId !== '') {
    userData['lead_id'] = [String(input.leadId)];
  }
  const customData: Record<string, unknown> = {
    ...(input.customData ?? {}),
  };
  const numValue = Number(input.value);
  if (Number.isFinite(numValue) && numValue > 0) {
    customData['currency'] = currency;
    customData['value'] = Number(numValue.toFixed(2));
  }
  const eventPayload: Record<string, unknown> = {
    event_name: eventName,
    event_time: input.eventTime ?? Math.floor(Date.now() / 1000),
    event_id: eventId,
    action_source: actionSource,
    event_source_url:
      input.eventSourceUrl && input.eventSourceUrl.startsWith('https://')
        ? input.eventSourceUrl
        : 'https://playbeat.digital',
    user_data: userData,
    ...(Object.keys(customData).length > 0 ? { custom_data: customData } : {}),
  };

  const body: Record<string, unknown> = {
    data: [eventPayload],
    ...(input.testEventCode?.trim() ? { test_event_code: input.testEventCode.trim().slice(0, 40) } : {}),
  };

  const res = await metaGraphFetch<{ events_received?: number; fbtrace_id?: string }>(
    `/${datasetId}/events`,
    cfg.accessToken,
    { method: 'POST', body },
  );

  if (!res.ok) {
    return {
      ok: false,
      datasetId,
      eventName,
      eventId,
      eventsReceived: 0,
      error: res.error,
    };
  }

  return {
    ok: true,
    datasetId,
    eventName,
    eventId,
    eventsReceived: Number(res.data?.events_received || 1),
    fbtraceId: res.data?.fbtrace_id,
  };
}

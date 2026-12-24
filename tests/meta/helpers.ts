// tests/meta/helpers.ts — shared test infrastructure extracted from
// tests/metaGcp.test.ts. WRITE-TESTS-ONLY artifact: no source files are modified.
import { vi } from 'vitest';
import crypto from 'node:crypto';
import type { CloudflareWhatsAppStatus } from '../../src/types.ts';

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

export const META_TOKEN = crypto.randomBytes(24).toString('hex');

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value.trim().toLowerCase(), 'utf8').digest('hex');
}

export function sha256Prefix(value: string): string {
  return `sha256:${crypto.createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 12)}…`;
}

export interface Reply {
  ok?: boolean;
  status?: number;
  payload?: unknown;
  badJson?: boolean;
}

/**
 * Stubs global fetch with canned responses matched by URL substring.
 * Unmatched URLs fall back to `{ ok: true, status: 200, payload: {} }`.
 */
export function stubUrlFetch(routes: Record<string, Reply>, fallback: Reply = {}) {
  const resolved = { ok: true, status: 200, payload: {}, ...fallback };
  const mock = vi.fn(async (input: any, _init?: any) => {
    const url = String(input);
    for (const key of Object.keys(routes)) {
      if (url.includes(key)) {
        const reply = routes[key]!;
        if (reply.badJson) {
          return {
            ok: reply.ok ?? true,
            status: reply.status ?? 200,
            json: async () => {
              throw new Error('invalid JSON payload');
            },
          };
        }
        return {
          ok: reply.ok ?? true,
          status: reply.status ?? 200,
          json: async () => reply.payload,
        };
      }
    }
    return { ok: resolved.ok, status: resolved.status, json: async () => resolved.payload };
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

export function stubMetaEnv(overrides: Record<string, string> = {}) {
  const defaults: Record<string, string> = {
    META_ACCESS_TOKEN: '',
    META_SYSTEM_USER_ID: '',
    META_BUSINESS_ID: '',
    META_WABA_ID: '',
    META_WA_PHONE_NUMBER_ID: '',
    META_DATASET_ID: '',
    META_PIXEL_ID: '',
    META_PAGE_ID: '',
    META_IG_ACCOUNT_ID: '',
    META_CATALOG_ID: '',
  };
  for (const [key, value] of Object.entries({ ...defaults, ...overrides })) {
    vi.stubEnv(key, value);
  }
}

export function makeCfWhatsApp(overrides: Partial<CloudflareWhatsAppStatus> = {}): CloudflareWhatsAppStatus {
  return {
    configured: true,
    wabaId: '',
    waPhoneNumberId: '',
    datasetId: '',
    metaAppConnected: true,
    metaAppEmail: 'ops@playbeat.digital',
    metaDatasetId: '',
    d1ConversationsCount: 3,
    d1MessagesCount: 9,
    d1PhoneNumbersCount: 1,
    d1IntegrationsCount: 1,
    recentMetaLogs: [],
    source: 'Cloudflare D1 (playbeat-crm) + KV (playbeat-digital-kv)',
    ...overrides,
  };
}

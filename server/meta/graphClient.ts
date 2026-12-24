import crypto from 'node:crypto';
import type { MetaGraphDiagnosticError } from '../../src/types.ts';
import { META_GRAPH_BASE } from './config.ts';

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value.trim().toLowerCase(), 'utf8').digest('hex');
}

export function sha256Prefix(value: string): string {
  return `sha256:${crypto.createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 12)}…`;
}

export interface MetaWabaRecord {
  id: string;
  name: string;
  currency?: string;
  account_review_status?: string;
  phone_numbers?: {
    data?: Array<{
      id: string;
      display_phone_number: string;
      verified_name: string;
      quality_rating?: string;
      code_verification_status?: string;
    }>;
  };
}

interface MetaGraphErrorPayload {
  message?: string;
  type?: string;
  code?: number;
  error_subcode?: number;
  fbtrace_id?: string;
}

export async function metaGraphFetch<T>(
  path: string,
  accessToken: string,
  options: { method?: 'GET' | 'POST'; body?: unknown } = {},
): Promise<{ ok: boolean; data?: T; error?: MetaGraphDiagnosticError }> {
  try {
    const res = await fetch(`${META_GRAPH_BASE}${path}`, {
      method: options.method || 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    });

    const json = (await res.json().catch(() => ({}))) as T & {
      error?: MetaGraphErrorPayload;
    };

    if (!res.ok || json.error) {
      const err = json.error;
      return {
        ok: false,
        error: {
          endpoint: path.split('?')[0],
          message: err?.message || `Meta Graph API HTTP ${res.status}`,
          type: err?.type || 'GraphException',
          code: typeof err?.code === 'number' ? err.code : res.status,
          subcode: typeof err?.error_subcode === 'number' ? err.error_subcode : null,
          ...(err?.fbtrace_id ? { fbtraceId: err.fbtrace_id } : {}),
        },
      };
    }

    return { ok: true, data: json };
  } catch (err: any) {
    return {
      ok: false,
      error: {
        endpoint: path.split('?')[0],
        message: err?.message || 'Unable to reach graph.facebook.com',
        type: 'NetworkError',
        code: null,
        subcode: null,
      },
    };
  }
}

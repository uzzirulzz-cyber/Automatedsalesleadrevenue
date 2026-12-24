// src/lib/analytics.ts — client-side funnel tracking, PII-free by construction.
//
// The payload is built field-by-field from a fixed allowlist, so it is structurally
// impossible to transmit names, emails, phones, notes or any free text. Unknown keys
// are dropped and (in dev builds) only their NAMES are logged — never their values.
// No side effects run at import time.

import { FUNNEL_EVENTS } from '../types';
import type { FunnelEventName, UtmParams } from '../types';

export { FUNNEL_EVENTS };

/** Extra fields callers may attach; all other keys are dropped before sending. */
export interface FunnelEventPayload {
  source?: string;
  campaign?: string;
  currency?: string;
  value?: number;
  demo?: boolean;
}

const MAX_TEXT_LEN = 80;
const MAX_CURRENCY_LEN = 8;
const UTM_KEYS = ['source', 'medium', 'campaign', 'term', 'content'] as const;

function cleanText(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;
}

/**
 * Returns the sanitized request body plus the names of every key that was dropped.
 * Exported for tests; it never returns the dropped values.
 */
export function sanitizeFunnelPayload(
  event: unknown,
  payload: unknown,
): { body: Record<string, unknown>; eventName: FunnelEventName | null; droppedKeys: string[] } {
  const eventName = FUNNEL_EVENTS.includes(event as FunnelEventName) ? (event as FunnelEventName) : null;
  const droppedKeys: string[] =
    event === null || event === undefined ? ['event'] : eventName ? [] : ['event'];
  const raw = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  const body: Record<string, unknown> = { event: eventName };
  for (const key of Object.keys(raw)) {
    if (key === 'source' || key === 'campaign') {
      const text = cleanText(raw[key], MAX_TEXT_LEN);
      if (text) body[key] = text;
      else droppedKeys.push(key);
    } else if (key === 'currency') {
      const text = cleanText(raw[key], MAX_CURRENCY_LEN);
      if (text) body.currency = text.toUpperCase();
      else droppedKeys.push(key);
    } else if (key === 'value') {
      const num = Number(raw[key]);
      if (Number.isFinite(num) && num >= 0) body.value = Math.round(num * 100) / 100;
      else droppedKeys.push(key);
    } else if (key === 'demo') {
      body.demo = Boolean(raw[key]);
    } else {
      droppedKeys.push(key);
    }
  }
  if (typeof payload !== 'object' || payload === null) droppedKeys.push('payload');
  return { body, eventName, droppedKeys };
}

function warnDroppedKeys(droppedKeys: string[]): void {
  if (!droppedKeys.length) return;
  const env = (import.meta as unknown as { env?: { DEV?: boolean } }).env;
  const isDev =
    typeof env?.DEV === 'boolean' ? env.DEV : !!(globalThis as { process?: { env?: object } }).process;
  if (isDev) {
    // Key names only — dropped values may be PII and are never logged.
    console.warn(`[analytics] dropped non-allowlisted funnel payload keys: ${droppedKeys.join(', ')}`);
  }
}

/**
 * Posts one aggregate funnel event. Fire-and-forget: tracking failures never
 * break the caller's flow. Returns false when the event name is not a funnel event.
 */
export async function trackFunnelEvent(
  event: FunnelEventName,
  payload?: FunnelEventPayload,
): Promise<boolean> {
  const { body, eventName, droppedKeys } = sanitizeFunnelPayload(event, payload);
  warnDroppedKeys(droppedKeys);
  if (!eventName) return false;
  try {
    await fetch('/api/flow/analytics/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      keepalive: true,
      body: JSON.stringify(body),
    });
  } catch {
    // Telemetry must never surface as a user-facing error.
  }
  return true;
}

/** Reads utm_* query parameters from the current URL (or a supplied search string). */
export function readUtmFromLocation(search?: string): UtmParams {
  const query = search ?? (typeof window !== 'undefined' ? window.location.search : '');
  const params = new URLSearchParams(query);
  const utm: UtmParams = {};
  for (const key of UTM_KEYS) {
    const value = cleanText(params.get(`utm_${key}`) ?? undefined, MAX_TEXT_LEN);
    if (value) utm[key] = value;
  }
  if (typeof window !== 'undefined') utm.landingPath = window.location.pathname.slice(0, MAX_TEXT_LEN);
  return utm;
}

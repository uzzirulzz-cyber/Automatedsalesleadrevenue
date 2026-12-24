// server/polarWebhook.ts — fail-closed Polar.sh webhook verification (B5).
//
// Polar signs webhook deliveries with the HMAC-SHA256 of the raw request body,
// delivered in the `webhook-secret` header, using the secret configured in the
// Polar dashboard. Without a configured secret every delivery is rejected.

import crypto from 'node:crypto';

export interface PolarWebhookInput {
  body: unknown;
  signature?: string | null;
  rawBody?: string | null;
}

/** In-memory replay guard: recently processed Polar event ids. */
const REPLAY_WINDOW_MS = 15 * 60 * 1000;
const seenEventIds = new Map<string, number>();

function pruneSeen(now: number): void {
  for (const [id, seenAt] of seenEventIds.entries()) {
    if (now - seenAt > REPLAY_WINDOW_MS) seenEventIds.delete(id);
  }
}

function timingSafeHexEqual(presented: string, expected: string): boolean {
  const a = Buffer.from(presented, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

export function verifyPolarWebhookSignature(
  input: PolarWebhookInput,
  env: Record<string, string | undefined>,
): string | null {
  const secret = (env['POLAR_WEBHOOK_SECRET'] || '').trim();
  if (!secret) {
    return 'Webhook rejected: POLAR_WEBHOOK_SECRET is not configured for signature verification.';
  }
  const presented = typeof input.signature === 'string' ? input.signature.trim() : '';
  if (!presented) {
    return 'Webhook rejected: missing webhook-secret signature header.';
  }
  const payload = typeof input.rawBody === 'string' ? input.rawBody : JSON.stringify(input.body ?? '');
  const expected = crypto.createHmac('sha256', secret).update(payload, 'utf8').digest('hex');
  if (!timingSafeHexEqual(presented, expected)) {
    return 'Webhook rejected: invalid webhook signature.';
  }
  return null;
}

/**
 * Verify + deduplicate a Polar webhook delivery. Returns null when accepted
 * (and marks the event id as seen), or an error string when rejected.
 */
export function acceptPolarWebhook(
  input: PolarWebhookInput,
  env: Record<string, string | undefined>,
): string | null {
  const signatureError = verifyPolarWebhookSignature(input, env);
  if (signatureError) return signatureError;

  const now = Date.now();
  pruneSeen(now);
  const body = input.body as Record<string, unknown> | undefined;
  const eventId = body && typeof body['id'] === 'string' ? body['id'] : null;
  if (eventId) {
    if (seenEventIds.has(eventId)) {
      return 'Webhook rejected: duplicate event (replay window).';
    }
    seenEventIds.set(eventId, now);
  }
  return null;
}

import crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { acceptPolarWebhook, verifyPolarWebhookSignature } from '../server/polarWebhook.ts';

/**
 * Polar.sh webhook verification (B5): fail-closed HMAC over the raw body keyed
 * by POLAR_WEBHOOK_SECRET, plus duplicate-event replay rejection.
 */

const SECRET = 'polar-webhook-secret';

function sign(raw: string): string {
  return crypto.createHmac('sha256', SECRET).update(raw, 'utf8').digest('hex');
}

const env = (): Record<string, string | undefined> => ({ POLAR_WEBHOOK_SECRET: SECRET });

describe('polarWebhook — signature verification', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('rejects deliveries when no secret is configured (fail closed)', () => {
    const raw = JSON.stringify({ id: 'evt_1', type: 'checkout.created' });
    const error = verifyPolarWebhookSignature(
      { body: JSON.parse(raw), signature: sign(raw), rawBody: raw },
      {},
    );
    expect(error).toContain('POLAR_WEBHOOK_SECRET is not configured');
  });

  it('rejects a missing signature header', () => {
    const error = verifyPolarWebhookSignature({ body: {}, signature: null, rawBody: '{}' }, env());
    expect(error).toContain('missing webhook-secret');
  });

  it('rejects an invalid signature', () => {
    const raw = JSON.stringify({ id: 'evt_1' });
    const error = verifyPolarWebhookSignature(
      { body: JSON.parse(raw), signature: 'deadbeef', rawBody: raw },
      env(),
    );
    expect(error).toContain('invalid webhook signature');
  });

  it('accepts a valid HMAC over the exact raw bytes', () => {
    const raw = JSON.stringify({ id: 'evt_ok_1', type: 'order.paid' });
    const error = verifyPolarWebhookSignature(
      { body: JSON.parse(raw), signature: sign(raw), rawBody: raw },
      env(),
    );
    expect(error).toBeNull();
  });

  it('falls back to serialized body when no raw body is available', () => {
    const body = { id: 'evt_ok_2' };
    const error = verifyPolarWebhookSignature(
      { body, signature: sign(JSON.stringify(body)) },
      env(),
    );
    expect(error).toBeNull();
  });
});

describe('polarWebhook — replay protection', () => {
  it('rejects a duplicate event id inside the replay window', () => {
    const raw = JSON.stringify({ id: 'evt_dup_1', type: 'subscription.created' });
    const input = { body: JSON.parse(raw), signature: sign(raw), rawBody: raw };
    expect(acceptPolarWebhook(input, env())).toBeNull();
    expect(acceptPolarWebhook(input, env())).toContain('duplicate event');
  });

  it('accepts distinct event ids', () => {
    const first = JSON.stringify({ id: 'evt_a', type: 't' });
    const second = JSON.stringify({ id: 'evt_b', type: 't' });
    expect(
      acceptPolarWebhook({ body: JSON.parse(first), signature: sign(first), rawBody: first }, env()),
    ).toBeNull();
    expect(
      acceptPolarWebhook(
        { body: JSON.parse(second), signature: sign(second), rawBody: second },
        env(),
      ),
    ).toBeNull();
  });
});

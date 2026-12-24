// tests/salesflow/analyticsClient.test.ts — the browser-side funnel tracker must be
// structurally incapable of sending personal data.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readUtmFromLocation, sanitizeFunnelPayload, trackFunnelEvent } from '../../src/lib/analytics.ts';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('sanitizeFunnelPayload', () => {
  it('keeps only allowlisted fields and reports dropped key names', () => {
    const { body, eventName, droppedKeys } = sanitizeFunnelPayload('payment_confirmed', {
      source: '  website-form  ',
      campaign: 'x'.repeat(200),
      currency: 'usd',
      value: 12.3456,
      demo: 1,
      email: 'rina@example.test',
      contactName: 'Rina Putra',
      phone: '+6281234567890',
      notes: 'private CRM note',
      leadId: 42,
    });

    expect(eventName).toBe('payment_confirmed');
    expect(body).toEqual({
      event: 'payment_confirmed',
      source: 'website-form',
      campaign: 'x'.repeat(80),
      currency: 'USD',
      value: 12.35,
      demo: true,
    });
    // Names of dropped keys only; no dropped value may reach the payload.
    expect(droppedKeys).toEqual(['email', 'contactName', 'phone', 'notes', 'leadId']);
    expect(JSON.stringify(body)).not.toContain('rina@example.test');
    expect(JSON.stringify(body)).not.toContain('Rina Putra');
  });

  it('rejects non-funnel events and malformed payloads', () => {
    expect(sanitizeFunnelPayload('purchase_made', {})).toMatchObject({ eventName: null });
    expect(sanitizeFunnelPayload('purchase_made', {}).droppedKeys).toContain('event');
    expect(sanitizeFunnelPayload(undefined, {}).droppedKeys).toContain('event');
    expect(sanitizeFunnelPayload('lead_submitted', 'free text').droppedKeys).toContain('payload');

    const blanks = sanitizeFunnelPayload('quote_sent', { source: '   ', value: -4, currency: '' });
    expect(blanks.body).toEqual({ event: 'quote_sent' });
    expect(blanks.droppedKeys).toEqual(['source', 'value', 'currency']);
  });
});

describe('trackFunnelEvent', () => {
  it('posts the sanitized body and never the dropped fields', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return { ok: true, status: 201, json: async () => ({ eventId: 1 }) } as Response;
      }),
    );

    // The type system blocks extra fields; this asserts the runtime also drops them
    // when a caller bypasses the types (untyped form data, spread payloads).
    const leaked = { source: 'referral', email: 'nope@example.test' } as unknown as Parameters<
      typeof trackFunnelEvent
    >[1];
    const sent = await trackFunnelEvent('lead_submitted', leaked);

    expect(sent).toBe(true);
    expect(calls[0].url).toBe('/api/flow/analytics/events');
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.credentials).toBe('include');
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ event: 'lead_submitted', source: 'referral' });
  });

  it('returns false for unknown events without calling the network', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    expect(await trackFunnelEvent('refund_paid_back' as never)).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('swallows transport failures so telemetry never breaks a user flow', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('offline');
      }),
    );

    await expect(trackFunnelEvent('checkout_started', { currency: 'eur' })).resolves.toBe(true);
  });
});

describe('readUtmFromLocation', () => {
  it('reads only utm_* parameters', () => {
    expect(
      readUtmFromLocation(
        '?utm_source=google&utm_medium=cpc&utm_campaign=q1&utm_email=a@b.test&utm_content=',
      ),
    ).toEqual({ source: 'google', medium: 'cpc', campaign: 'q1' });
    expect(readUtmFromLocation('?nothing=1')).toEqual({});
  });
});

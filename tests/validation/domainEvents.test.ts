import { describe, expect, it } from 'vitest';
import {
  parseDomainEventIngest,
  parseDomainIntegrationInput,
  parseInboundWebhookProviderId,
} from '../../server/requestValidation.ts';

describe('requestValidation extended: inbound webhook provider id', () => {
  it('accepts and trims a provider id', () => {
    expect(parseInboundWebhookProviderId({ providerId: ' meta ' })).toEqual({
      ok: true,
      value: 'meta',
    });
    expect(parseInboundWebhookProviderId({ providerId: 'x'.repeat(120) }).ok).toBe(true);
  });

  it('rejects invalid provider id payloads', () => {
    const invalid: unknown[] = [
      'nope',
      null,
      undefined,
      42,
      [],
      {},
      { providerId: '' },
      { providerId: ' ' },
      { providerId: 'x'.repeat(121) },
      { providerId: 42 },
      { providerId: ['meta'] },
      { providerId: { id: 'meta' } },
    ];
    for (const input of invalid) {
      expect(parseInboundWebhookProviderId(input).ok).toBe(false);
    }
  });
});

describe('requestValidation extended: domain integration input', () => {
  const base = {
    source_id: 'my-site',
    name: 'My Site',
    active: true,
    permitted_event_types: ['lead.created', 'order.created'],
    secret: 'x'.repeat(64),
  };

  it('accepts a full domain integration payload', () => {
    expect(parseDomainIntegrationInput(base)).toEqual({ ok: true, value: base });
  });

  it('accepts a minimal payload with source_id and name', () => {
    expect(parseDomainIntegrationInput({ source_id: 'my-site', name: 'My Site' })).toEqual({
      ok: true,
      value: { source_id: 'my-site', name: 'My Site' },
    });
  });

  it('trims name but validates source_id as-is', () => {
    expect(parseDomainIntegrationInput({ source_id: '  my-site  ', name: 'x' }).ok).toBe(false);
    const result = parseDomainIntegrationInput({
      source_id: 'my-site',
      name: '  My Site  ',
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.name).toBe('My Site');
    }
  });

  it('rejects non-object inputs', () => {
    expect(parseDomainIntegrationInput('nope').ok).toBe(false);
    expect(parseDomainIntegrationInput(null).ok).toBe(false);
    expect(parseDomainIntegrationInput(undefined).ok).toBe(false);
    expect(parseDomainIntegrationInput(42).ok).toBe(false);
    expect(parseDomainIntegrationInput([]).ok).toBe(false);
  });

  it('rejects missing source_id and name', () => {
    expect(parseDomainIntegrationInput({ name: 'My Site' }).ok).toBe(false);
    expect(parseDomainIntegrationInput({ source_id: 'my-site' }).ok).toBe(false);
  });

  it('rejects invalid source_ids', () => {
    expect(parseDomainIntegrationInput({ source_id: '', name: 'x' }).ok).toBe(false);
    expect(parseDomainIntegrationInput({ source_id: 'x'.repeat(65), name: 'x' }).ok).toBe(false);
    expect(parseDomainIntegrationInput({ source_id: '-my-site', name: 'x' }).ok).toBe(false);
    expect(parseDomainIntegrationInput({ source_id: 'my-site-', name: 'x' }).ok).toBe(false);
    expect(parseDomainIntegrationInput({ source_id: 'my__site', name: 'x' }).ok).toBe(false);
    expect(parseDomainIntegrationInput({ source_id: 'my site', name: 'x' }).ok).toBe(false);
    expect(parseDomainIntegrationInput({ source_id: 'my.site', name: 'x' }).ok).toBe(false);
    expect(parseDomainIntegrationInput({ source_id: 42, name: 'x' }).ok).toBe(false);
    expect(parseDomainIntegrationInput({ source_id: 'My-Site', name: 'x' }).ok).toBe(false);
  });

  it('rejects invalid names', () => {
    expect(parseDomainIntegrationInput({ source_id: 'my-site', name: '' }).ok).toBe(false);
    expect(parseDomainIntegrationInput({ source_id: 'my-site', name: 'x'.repeat(121) }).ok).toBe(false);
    expect(parseDomainIntegrationInput({ source_id: 'my-site', name: 42 }).ok).toBe(false);
  });

  it('accepts and rejects optional active as boolean only', () => {
    expect(parseDomainIntegrationInput({ ...base, active: false })).toEqual({
      ok: true,
      value: { ...base, active: false },
    });
    expect(parseDomainIntegrationInput({ ...base, active: 1 }).ok).toBe(false);
    expect(parseDomainIntegrationInput({ ...base, active: 'true' }).ok).toBe(false);
  });

  it('accepts valid permitted_event_types and rejects unknown ones', () => {
    expect(parseDomainIntegrationInput({ ...base, permitted_event_types: ['payment.completed'] }).ok).toBe(
      true,
    );
    expect(parseDomainIntegrationInput({ ...base, permitted_event_types: ['bogus.event'] }).ok).toBe(false);
    expect(parseDomainIntegrationInput({ ...base, permitted_event_types: 'lead.created' }).ok).toBe(false);
  });

  it('rejects secret longer than 256 characters', () => {
    expect(parseDomainIntegrationInput({ ...base, secret: 'x'.repeat(257) }).ok).toBe(false);
  });

  it('accepts and trims optional business_identity', () => {
    expect(parseDomainIntegrationInput({ ...base, business_identity: '  Acme Corp  ' })).toEqual({
      ok: true,
      value: { ...base, business_identity: 'Acme Corp' },
    });
  });

  it('rejects business_identity over 200 characters', () => {
    expect(parseDomainIntegrationInput({ ...base, business_identity: 'x'.repeat(201) }).ok).toBe(false);
  });

  it('rejects source_site over 500 characters', () => {
    expect(parseDomainEventIngest({ ...base, source_site: 'x'.repeat(501) }).ok).toBe(false);
  });
});

describe('requestValidation extended: domain event ingest input', () => {
  const base = {
    event_id: 'evt-550e8400',
    event_type: 'lead.created',
    source_domain: 'examplecom',
    occurred_at: '2026-01-01T00:00:00.000Z',
    payload: { page: '/' },
  };

  it('accepts a full domain event ingest payload', () => {
    expect(parseDomainEventIngest(base)).toEqual({ ok: true, value: base });
  });

  it('accepts a minimal payload and defaults occurred_at', () => {
    const result = parseDomainEventIngest({
      event_id: 'evt-550e8400',
      event_type: 'order.created',
      source_domain: 'examplecom',
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.event_id).toBe('evt-550e8400');
      expect(result.value.event_type).toBe('order.created');
      expect(result.value.source_domain).toBe('examplecom');
      expect(typeof result.value.occurred_at).toBe('string');
      if (result.value.occurred_at !== undefined) {
        expect(typeof new Date(result.value.occurred_at).getTime()).toBe('number');
      }
      expect(result.value.payload).toBeUndefined();
    }
  });

  it('rejects non-object inputs', () => {
    expect(parseDomainEventIngest('nope').ok).toBe(false);
    expect(parseDomainEventIngest(null).ok).toBe(false);
    expect(parseDomainEventIngest(undefined).ok).toBe(false);
    expect(parseDomainEventIngest(42).ok).toBe(false);
    expect(parseDomainEventIngest([]).ok).toBe(false);
  });

  it('rejects missing or invalid event_id', () => {
    expect(parseDomainEventIngest({ event_type: 'lead.created', source_domain: 'x.com' }).ok).toBe(false);
    expect(
      parseDomainEventIngest({ event_id: '', event_type: 'lead.created', source_domain: 'x.com' }).ok,
    ).toBe(false);
    expect(
      parseDomainEventIngest({ event_id: 42, event_type: 'lead.created', source_domain: 'x.com' }).ok,
    ).toBe(false);
    expect(
      parseDomainEventIngest({
        event_id: 'x'.repeat(129),
        event_type: 'lead.created',
        source_domain: 'x.com',
      }).ok,
    ).toBe(false);
  });

  it('rejects unsupported event types', () => {
    expect(parseDomainEventIngest({ ...base, event_type: 'invalid_event' }).ok).toBe(false);
    expect(parseDomainEventIngest({ ...base, event_type: '' }).ok).toBe(false);
  });

  it('rejects missing or invalid source_domain', () => {
    expect(parseDomainEventIngest({ ...base, source_domain: undefined }).ok).toBe(false);
    expect(parseDomainEventIngest({ ...base, source_domain: 'exa mple.com' }).ok).toBe(false);
    expect(parseDomainEventIngest({ ...base, source_domain: '-example.com' }).ok).toBe(false);
    expect(parseDomainEventIngest({ ...base, source_domain: 42 }).ok).toBe(false);
  });

  it('accepts any bounded string occurred_at and defaults when omitted', () => {
    expect(parseDomainEventIngest({ ...base, occurred_at: '2026-06-15T12:30:00Z' }).ok).toBe(true);
    expect(parseDomainEventIngest({ ...base, occurred_at: 'not-a-date' }).ok).toBe(true);
    expect(parseDomainEventIngest({ ...base, occurred_at: '' }).ok).toBe(false);
    expect(parseDomainEventIngest({ ...base, occurred_at: 'x'.repeat(65) }).ok).toBe(false);
    expect(parseDomainEventIngest({ ...base, occurred_at: 42 }).ok).toBe(false);
  });

  it('accepts optional customer_id, lead_id, source_site and rejects oversized ones', () => {
    expect(
      parseDomainEventIngest({
        ...base,
        customer_id: 'cust-1',
        lead_id: 'lead-1',
        source_site: '  https://example.com/page  ',
      }).ok,
    ).toBe(true);
    expect(parseDomainEventIngest({ ...base, customer_id: 'x'.repeat(129) }).ok).toBe(false);
    expect(parseDomainEventIngest({ ...base, lead_id: 'x'.repeat(129) }).ok).toBe(false);
    expect(parseDomainEventIngest({ ...base, source_site: 'x'.repeat(501) }).ok).toBe(false);
  });

  it('rejects invalid payload', () => {
    expect(parseDomainEventIngest({ ...base, payload: 'nope' }).ok).toBe(false);
    expect(parseDomainEventIngest({ ...base, payload: [1, 2] }).ok).toBe(false);
  });
});

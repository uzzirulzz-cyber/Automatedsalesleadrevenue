import { describe, expect, it } from 'vitest';
import {
  qatomCatalogSearchInput,
  qatomFeedbackBody,
  qatomServiceQuoteBody,
  qatomSkuVerifyBody,
} from '../server/schemas/qatom.ts';

describe('qatom catalog search schema', () => {
  it('accepts all fields', () => {
    const result = qatomCatalogSearchInput.safeParse({
      query: 'laptop',
      kind: 'services',
      max_price_usd: 100,
      limit: 10,
    });
    expect(result.success).toBe(true);
  });

  it('accepts minimal input', () => {
    const result = qatomCatalogSearchInput.safeParse({});
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.kind).toBe('digital');
      expect(result.data.limit).toBe(8);
    }
  });

  it('rejects invalid kind', () => {
    const result = qatomCatalogSearchInput.safeParse({ kind: 'invalid' });
    expect(result.success).toBe(false);
  });

  it('rejects negative max_price_usd', () => {
    const result = qatomCatalogSearchInput.safeParse({ max_price_usd: -1 });
    expect(result.success).toBe(false);
  });

  it('rejects limit below 1', () => {
    const result = qatomCatalogSearchInput.safeParse({ limit: 0 });
    expect(result.success).toBe(false);
  });

  it('rejects limit above 25', () => {
    const result = qatomCatalogSearchInput.safeParse({ limit: 30 });
    expect(result.success).toBe(false);
  });

  it('rejects extra properties', () => {
    const result = qatomCatalogSearchInput.safeParse({ query: 'test', extra: 'nope' });
    expect(result.success).toBe(false);
  });
});

describe('qatom feedback schema', () => {
  it('accepts valid feedback', () => {
    const result = qatomFeedbackBody.safeParse({ message: 'Great service!', rating: 5 });
    expect(result.success).toBe(true);
  });

  it('defaults rating to 5', () => {
    const result = qatomFeedbackBody.safeParse({ message: 'Great service!' });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.rating).toBe(5);
  });

  it('rejects message too short', () => {
    const result = qatomFeedbackBody.safeParse({ message: 'hi' });
    expect(result.success).toBe(false);
  });

  it('rejects message too long', () => {
    const result = qatomFeedbackBody.safeParse({ message: 'a'.repeat(501) });
    expect(result.success).toBe(false);
  });

  it('rejects missing message', () => {
    const result = qatomFeedbackBody.safeParse({ rating: 5 });
    expect(result.success).toBe(false);
  });

  it('rejects rating below 1', () => {
    const result = qatomFeedbackBody.safeParse({ message: 'OK', rating: 0 });
    expect(result.success).toBe(false);
  });

  it('rejects rating above 5', () => {
    const result = qatomFeedbackBody.safeParse({ message: 'OK', rating: 6 });
    expect(result.success).toBe(false);
  });

  it('rejects non-integer rating', () => {
    const result = qatomFeedbackBody.safeParse({ message: 'OK', rating: 3.5 });
    expect(result.success).toBe(false);
  });

  it('rejects extra properties', () => {
    const result = qatomFeedbackBody.safeParse({ message: 'OK', rating: 5, extra: 'nope' });
    expect(result.success).toBe(false);
  });
});

describe('qatom service quote schema', () => {
  it('accepts valid quote request', () => {
    const result = qatomServiceQuoteBody.safeParse({
      sku: 'SV-001',
      company_name: 'Acme Corp',
      currency: 'USD',
    });
    expect(result.success).toBe(true);
  });

  it('defaults company_name and currency', () => {
    const result = qatomServiceQuoteBody.safeParse({ sku: 'SV-001' });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.company_name).toBe('Client Organization');
      expect(result.data.currency).toBe('USD');
    }
  });

  it('rejects missing sku', () => {
    const result = qatomServiceQuoteBody.safeParse({ company_name: 'Acme' });
    expect(result.success).toBe(false);
  });

  it('rejects empty sku', () => {
    const result = qatomServiceQuoteBody.safeParse({ sku: '' });
    expect(result.success).toBe(false);
  });

  it('rejects invalid currency', () => {
    const result = qatomServiceQuoteBody.safeParse({
      sku: 'SV-001',
      currency: 'EUR',
    });
    expect(result.success).toBe(false);
  });

  it('rejects extra properties', () => {
    const result = qatomServiceQuoteBody.safeParse({
      sku: 'SV-001',
      extra: 'nope',
    });
    expect(result.success).toBe(false);
  });
});

describe('qatom SKU verify schema', () => {
  it('accepts valid sku', () => {
    const result = qatomSkuVerifyBody.safeParse({ sku: 'DP-001' });
    expect(result.success).toBe(true);
  });

  it('rejects missing sku', () => {
    const result = qatomSkuVerifyBody.safeParse({});
    expect(result.success).toBe(false);
  });

  it('rejects empty sku', () => {
    const result = qatomSkuVerifyBody.safeParse({ sku: '' });
    expect(result.success).toBe(false);
  });

  it('rejects extra properties', () => {
    const result = qatomSkuVerifyBody.safeParse({ sku: 'DP-001', extra: 'nope' });
    expect(result.success).toBe(false);
  });
});

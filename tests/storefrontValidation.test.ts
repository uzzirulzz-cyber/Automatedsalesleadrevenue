import { describe, expect, it } from 'vitest';
import { storefrontCatalogQuery } from '../server/schemas/storefront.ts';

describe('storefront catalog schema', () => {
  it('accepts all fields', () => {
    const result = storefrontCatalogQuery.safeParse({
      q: 'laptop',
      category: 'electronics',
      maxPriceUsd: 999,
      limit: 10,
      offset: 0,
    });
    expect(result.success).toBe(true);
  });

  it('accepts minimal input with defaults', () => {
    const result = storefrontCatalogQuery.safeParse({});
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.q).toBe('');
      expect(result.data.category).toBe('all');
      expect(result.data.limit).toBe(24);
      expect(result.data.offset).toBe(0);
    }
  });

  it('accepts only query', () => {
    const result = storefrontCatalogQuery.safeParse({ q: 'phone' });
    expect(result.success).toBe(true);
  });

  it('rejects limit below 1', () => {
    const result = storefrontCatalogQuery.safeParse({ limit: 0 });
    expect(result.success).toBe(false);
  });

  it('rejects limit above 100', () => {
    const result = storefrontCatalogQuery.safeParse({ limit: 101 });
    expect(result.success).toBe(false);
  });

  it('rejects negative maxPriceUsd', () => {
    const result = storefrontCatalogQuery.safeParse({ maxPriceUsd: -1 });
    expect(result.success).toBe(false);
  });

  it('rejects negative offset', () => {
    const result = storefrontCatalogQuery.safeParse({ offset: -1 });
    expect(result.success).toBe(false);
  });

  it('rejects non-integer limit', () => {
    const result = storefrontCatalogQuery.safeParse({ limit: 10.5 });
    expect(result.success).toBe(false);
  });

  it('rejects extra properties', () => {
    const result = storefrontCatalogQuery.safeParse({ q: 'test', extra: 'nope' });
    expect(result.success).toBe(false);
  });
});

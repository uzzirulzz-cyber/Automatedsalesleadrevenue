import { describe, expect, it } from 'vitest';
import { polarCheckoutBody, polarProductBody } from '../server/schemas/polar.ts';

describe('polar product schema', () => {
  it('accepts a complete product', () => {
    const result = polarProductBody.safeParse({
      organizationId: 'org-123',
      name: 'Pro Plan',
      description: 'Monthly subscription',
      priceUsdCents: 999,
      recurringInterval: 'month',
    });
    expect(result.success).toBe(true);
  });

  it('accepts minimal required fields', () => {
    const result = polarProductBody.safeParse({
      organizationId: 'org-123',
      name: 'Basic',
      priceUsdCents: 1,
    });
    expect(result.success).toBe(true);
  });

  it('rejects missing organizationId', () => {
    const result = polarProductBody.safeParse({ name: 'Basic', priceUsdCents: 1 });
    expect(result.success).toBe(false);
  });

  it('rejects missing name', () => {
    const result = polarProductBody.safeParse({
      organizationId: 'org-123',
      priceUsdCents: 1,
    });
    expect(result.success).toBe(false);
  });

  it('rejects empty name', () => {
    const result = polarProductBody.safeParse({
      organizationId: 'org-123',
      name: '',
      priceUsdCents: 1,
    });
    expect(result.success).toBe(false);
  });

  it('rejects non-positive price', () => {
    const result = polarProductBody.safeParse({
      organizationId: 'org-123',
      name: 'Basic',
      priceUsdCents: 0,
    });
    expect(result.success).toBe(false);
  });

  it('rejects negative price', () => {
    const result = polarProductBody.safeParse({
      organizationId: 'org-123',
      name: 'Basic',
      priceUsdCents: -5,
    });
    expect(result.success).toBe(false);
  });

  it('rejects non-integer price', () => {
    const result = polarProductBody.safeParse({
      organizationId: 'org-123',
      name: 'Basic',
      priceUsdCents: 9.99,
    });
    expect(result.success).toBe(false);
  });

  it('rejects invalid recurring interval', () => {
    const result = polarProductBody.safeParse({
      organizationId: 'org-123',
      name: 'Basic',
      priceUsdCents: 1,
      recurringInterval: 'week',
    });
    expect(result.success).toBe(false);
  });

  it('rejects name too long', () => {
    const result = polarProductBody.safeParse({
      organizationId: 'org-123',
      name: 'a'.repeat(201),
      priceUsdCents: 1,
    });
    expect(result.success).toBe(false);
  });

  it('rejects extra properties', () => {
    const result = polarProductBody.safeParse({
      organizationId: 'org-123',
      name: 'Basic',
      priceUsdCents: 1,
      extra: 'nope',
    });
    expect(result.success).toBe(false);
  });
});

describe('polar checkout schema', () => {
  it('accepts a complete checkout request', () => {
    const result = polarCheckoutBody.safeParse({
      productId: 'prod-123',
      customerEmail: 'user@example.com',
    });
    expect(result.success).toBe(true);
  });

  it('accepts minimal required fields', () => {
    const result = polarCheckoutBody.safeParse({ productId: 'prod-123' });
    expect(result.success).toBe(true);
  });

  it('rejects missing productId', () => {
    const result = polarCheckoutBody.safeParse({ customerEmail: 'user@example.com' });
    expect(result.success).toBe(false);
  });

  it('rejects empty productId', () => {
    const result = polarCheckoutBody.safeParse({ productId: '' });
    expect(result.success).toBe(false);
  });

  it('rejects invalid email', () => {
    const result = polarCheckoutBody.safeParse({
      productId: 'prod-123',
      customerEmail: 'not-an-email',
    });
    expect(result.success).toBe(false);
  });

  it('rejects extra properties', () => {
    const result = polarCheckoutBody.safeParse({
      productId: 'prod-123',
      extra: 'nope',
    });
    expect(result.success).toBe(false);
  });
});

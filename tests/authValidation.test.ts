import { describe, expect, it } from 'vitest';
import { authUrlQuery } from '../server/schemas/auth.ts';

describe('auth url query schema', () => {
  it('accepts default scopeMode and callbackPath', () => {
    const result = authUrlQuery.safeParse({});
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.scopeMode).toBe('identity');
      expect(result.data.callbackPath).toBe('/auth/callback');
    }
  });

  it('accepts gcp scopeMode', () => {
    const result = authUrlQuery.safeParse({ scopeMode: 'gcp' });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.scopeMode).toBe('gcp');
  });

  it('accepts adsense scopeMode', () => {
    const result = authUrlQuery.safeParse({ scopeMode: 'adsense' });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.scopeMode).toBe('adsense');
  });

  it('accepts alternative callback paths', () => {
    for (const path of ['/auth/callback', '/api/callback', '/api/callbacl']) {
      const result = authUrlQuery.safeParse({ callbackPath: path });
      expect(result.success).toBe(true);
      if (result.success) expect(result.data.callbackPath).toBe(path);
    }
  });

  it('rejects invalid scopeMode', () => {
    const result = authUrlQuery.safeParse({ scopeMode: 'invalid' });
    expect(result.success).toBe(false);
  });

  it('rejects invalid callbackPath', () => {
    const result = authUrlQuery.safeParse({ callbackPath: '/evil' });
    expect(result.success).toBe(false);
  });

  it('rejects extra properties', () => {
    const result = authUrlQuery.safeParse({ scopeMode: 'identity', extra: 'nope' });
    expect(result.success).toBe(false);
  });
});

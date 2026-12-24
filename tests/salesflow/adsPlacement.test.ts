// tests/salesflow/adsPlacement.test.ts — publisher ads must stay off CRM/admin/checkout
// and off by default until an operator explicitly approves ad activation.
import { describe, expect, it } from 'vitest';
import { AD_BLOCKLIST_PREFIXES, isAdEligible } from '../../src/components/ads/AdSlot.tsx';
import type { FlowAdConfig } from '../../src/types.ts';

function config(overrides: Partial<FlowAdConfig> = {}): FlowAdConfig {
  return {
    adsense: { enabled: false, status: 'disconnected', earningsSource: 'none', reportDelayDays: 7 },
    googleAds: {
      enabled: false,
      hasPaidCampaigns: false,
      status: 'disconnected',
      spendSource: 'none',
      reportDelayDays: 1,
      conversionActions: [],
    },
    placement: { publicPageAllowlist: [], adsOnCrmAdminCheckout: false },
    ...overrides,
  } as FlowAdConfig;
}

const withAdsOn = (allowlist: string[]) =>
  config({
    adsense: { ...config().adsense, enabled: true, publisherId: 'pub-1' },
    placement: { publicPageAllowlist: allowlist, adsOnCrmAdminCheckout: false },
  });

describe('isAdEligible', () => {
  it('renders nothing without a config or with the shipped defaults', () => {
    expect(isAdEligible('/blog', null)).toBe(false);
    expect(isAdEligible('/blog', undefined)).toBe(false);
    expect(isAdEligible('/blog', config())).toBe(false);
    expect(isAdEligible('/blog', { adsense: {}, placement: {} } as never)).toBe(false);
  });

  it('refuses to render on CRM, admin and checkout surfaces even if misconfigured', () => {
    const misconfigured = withAdsOn(AD_BLOCKLIST_PREFIXES.concat(['/']));
    for (const path of [
      '/crm',
      '/checkout',
      '/settings',
      '/wallet',
      '/admin',
      '/security',
      '/storefront/checkout',
      '/sales',
    ]) {
      expect(isAdEligible(path, misconfigured)).toBe(false);
    }
    expect(isAdEligible('/', misconfigured)).toBe(false);
    expect(isAdEligible('/sales/anything', withAdsOn(['/sales/anything']))).toBe(false);
  });

  it('returns false when a future config flips the CRM/admin/checkout flag', () => {
    const flipped = withAdsOn(['/crm']);
    flipped.placement.adsOnCrmAdminCheckout = true as false;
    expect(isAdEligible('/crm', flipped)).toBe(false);
  });

  it('renders only on allowlisted public paths', () => {
    const allowed = withAdsOn(['/blog', '/pricing/']);
    expect(isAdEligible('/blog', allowed)).toBe(true);
    expect(isAdEligible('/blog/scaling-outreach', allowed)).toBe(true);
    expect(isAdEligible('/blog/', allowed)).toBe(true);
    expect(isAdEligible('/pricing', allowed)).toBe(true);
    expect(isAdEligible('/about', allowed)).toBe(false);
    expect(isAdEligible('/bloggish', allowed)).toBe(false);
  });

  it('ignores malformed allowlist entries', () => {
    expect(isAdEligible('/x', withAdsOn(['blog', '', '   ', 'crm'] as never))).toBe(false);
    expect(isAdEligible('/blog', withAdsOn(['blog'] as never))).toBe(false);
    const broken = withAdsOn(['/blog']);
    broken.placement.publicPageAllowlist = 'not-an-array' as never;
    expect(isAdEligible('/blog', broken)).toBe(false);
  });

  it('rejects non-string pathnames', () => {
    expect(isAdEligible(undefined as never, withAdsOn(['/blog']))).toBe(false);
  });
});

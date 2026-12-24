// src/components/ads/AdSlot.tsx — publisher ad slot with hard placement guardrails.
//
// Ads render ONLY when (a) the ad config has adsense.enabled === true AND (b) the
// current pathname is on config.placement.publicPageAllowlist, AND (c) the path is not
// on an explicit CRM/admin/checkout/auth blocklist. The backend always returns
// enabled:false in this build, so nothing renders in practice — ads stay off until an
// operator explicitly approves live ad delivery.

import React, { useEffect, useState } from 'react';
import type { FlowAdConfig } from '../../types';
import { api } from '../../lib/api';

/** Non-public surfaces. An allowlist entry that matches one of these is ignored. */
export const AD_BLOCKLIST_PREFIXES = [
  '/',
  '/api',
  '/admin',
  '/crm',
  '/checkout',
  '/auth',
  '/login',
  '/logout',
  '/settings',
  '/wallet',
  '/sales',
  '/security',
  '/storefront',
  '/dashboard',
  '/app',
];

/** Unit-testable eligibility gate: defaults to NOT rendering in every ambiguous case. */
export function isAdEligible(pathname: string, config: FlowAdConfig | null | undefined): boolean {
  if (!config || typeof pathname !== 'string') return false;
  if (config.adsense.enabled !== true) return false;
  if (config.placement.adsOnCrmAdminCheckout !== false) return false;
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (AD_BLOCKLIST_PREFIXES.some((prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`))) {
    return false;
  }
  const allowlist = Array.isArray(config.placement.publicPageAllowlist)
    ? config.placement.publicPageAllowlist
    : [];
  return allowlist.some((entry) => {
    const path = typeof entry === 'string' ? entry.trim() : '';
    if (
      !path ||
      !path.startsWith('/') ||
      AD_BLOCKLIST_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`))
    ) {
      return false;
    }
    return normalized === path.replace(/\/+$/, '') || normalized.startsWith(`${path.replace(/\/+$/, '')}/`);
  });
}

export interface AdSlotProps {
  /** Omit to load the config from /api/flow/ad-revenue on mount. */
  config?: FlowAdConfig | null;
  /** Injected for tests/SSR; defaults to window.location.pathname. */
  pathname?: string;
  /** Slot label kept for layout parity when ads are off (renders nothing by default). */
  className?: string;
}

export const AdSlot: React.FC<AdSlotProps> = ({ config: configProp, pathname, className = '' }) => {
  const [fetchedConfig, setFetchedConfig] = useState<FlowAdConfig | null>(null);

  useEffect(() => {
    if (configProp !== undefined) return;
    let mounted = true;
    api
      .getFlowAdRevenue()
      .then((res) => {
        if (mounted) setFetchedConfig(res.config || null);
      })
      .catch(() => {
        // A failed config fetch must not throw and must not show ads.
      });
    return () => {
      mounted = false;
    };
  }, [configProp]);

  const config = configProp === undefined ? fetchedConfig : configProp;
  const path = pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '/');
  if (!isAdEligible(path, config)) return null;

  return (
    <div
      className={`rounded-xl border border-white/10 bg-[#0b1322]/60 p-3 text-center text-[10px] uppercase tracking-widest text-slate-500 ${className}`}
      data-ad-slot="true"
      aria-label="Advertisement"
    >
      Ad slot · {config?.adsense.publisherId || 'unconfigured'} · {path}
    </div>
  );
};

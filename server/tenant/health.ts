// server/tenant/health.ts — integration health, retry visibility and staleness.
// Reports each source as connected / stale / unavailable with the reason, so the UI
// never presents missing provider data as a real number.

import { listAudit } from './audit.ts';
import type { RelationalDb } from '../db/relational.ts';
import { tenantStateMeta } from './store.ts';
import { loadTenantState } from './store.ts';

export interface IntegrationStatus {
  key: string;
  label: string;
  status: 'connected' | 'stale' | 'unavailable' | 'disabled';
  detail: string;
  lastDataAt?: string | null;
  staleAfterDays?: number;
  requires?: string;
}

export interface TenantHealth {
  generatedAt: string;
  orgId: string;
  storage: {
    dialect: 'sqlite' | 'd1';
    location: string;
    migrationsApplied: number;
    tenantStateVersion: number | null;
    tenantStateUpdatedAt: string | null;
  };
  integrations: IntegrationStatus[];
  retries: {
    providerEvents: number;
    duplicateDeliveries: number;
    outOfOrder: number;
    failed: number;
    pendingJobs: number;
    lastError: { action: string; at: string } | null;
  };
}

function daysBetween(iso: string, now: number): number {
  return Math.floor((now - Date.parse(iso)) / 86_400_000);
}

export async function integrationHealth(
  db: RelationalDb,
  orgId: string,
  env: Record<string, unknown> = {},
): Promise<TenantHealth> {
  const now = Date.now();
  const meta = await tenantStateMeta(db, orgId);
  const state = await loadTenantState(db, orgId);
  const config = state.flowAdConfig;

  const count = async (sql: string, ...params: unknown[]) => {
    const row = await db
      .prepare(sql)
      .bind(...params)
      .first<{ n: number | string }>();
    return Number(row?.n ?? 0);
  };

  const integrations: IntegrationStatus[] = [];

  integrations.push({
    key: 'tenant-store',
    label: 'Tenant data store',
    status: 'connected',
    detail: `${db.dialect} database holding organization-scoped CRM state.`,
    lastDataAt: meta?.updatedAt ?? null,
  });

  const latestDay = (rows: Array<{ day?: string }> | undefined): string | null =>
    (rows || []).reduce<string | null>(
      (latest, row) => (row.day && (!latest || row.day > latest) ? row.day : latest),
      null,
    );
  const adsenseLastDay = latestDay(state.adsenseEarnings);

  if (!config?.adsense?.publisherId) {
    integrations.push({
      key: 'adsense',
      label: 'Google AdSense',
      status: 'unavailable',
      detail: 'No publisher account recorded for this organization.',
      requires: 'AdSense publisher ID + OAuth credentials',
    });
  } else if (config.adsense.earningsSource === 'none') {
    integrations.push({
      key: 'adsense',
      label: 'Google AdSense',
      status: 'disabled',
      detail: 'Publisher account stored but no earnings source is selected.',
      lastDataAt: adsenseLastDay,
    });
  } else {
    const lastDay = adsenseLastDay;
    const stale = !lastDay || daysBetween(lastDay, now) > (config.adsense.reportDelayDays || 7) + 3;
    integrations.push({
      key: 'adsense',
      label: 'Google AdSense',
      status: stale ? 'stale' : 'connected',
      detail: stale
        ? `Earnings source is ${config.adsense.earningsSource} but the newest snapshot is ${lastDay ?? 'missing'}; provider reporting is delayed.`
        : `Earnings source ${config.adsense.earningsSource}, newest snapshot ${lastDay}.`,
      lastDataAt: lastDay,
      staleAfterDays: (config.adsense.reportDelayDays || 7) + 3,
    });
  }

  if (!config?.googleAds?.customerId) {
    integrations.push({
      key: 'google-ads',
      label: 'Google Ads',
      status: 'unavailable',
      detail: 'No customer account recorded; conversion tracking stays off.',
      requires: 'Google Ads developer token + customer ID',
    });
  } else if (!config.googleAds.hasPaidCampaigns) {
    integrations.push({
      key: 'google-ads',
      label: 'Google Ads',
      status: 'disabled',
      detail:
        'Account stored, but no paid campaigns are flagged, so spend and conversion tracking are not reported.',
    });
  } else {
    const lastDay = latestDay(state.adSpend);
    const stale = !lastDay || daysBetween(lastDay, now) > (config.googleAds.reportDelayDays || 1) + 2;
    integrations.push({
      key: 'google-ads',
      label: 'Google Ads',
      status: stale ? 'stale' : 'connected',
      detail: stale
        ? `Spend source is ${config.googleAds.spendSource} but the newest snapshot is ${lastDay ?? 'missing'}.`
        : `Spend source ${config.googleAds.spendSource}, newest snapshot ${lastDay}.`,
      lastDataAt: lastDay,
      staleAfterDays: (config.googleAds.reportDelayDays || 1) + 2,
    });
  }

  const paymentProviders: Array<[string, string, string, string]> = [
    ['polar', 'Polar checkout (sandbox)', 'POLAR_ACCESS_TOKEN', 'POLAR_ACCESS_TOKEN'],
    ['trongrid', 'USDT TRC-20 verification', 'TRONGRID_API_KEY + USDT_ADDRESS', 'TRONGRID_API_KEY'],
    ['resend', 'Outreach delivery', 'RESEND_API_KEY + OWNER_EMAIL', 'RESEND_API_KEY'],
    ['nvidia', 'AI research and summaries', 'NVIDIA_API_KEY', 'NVIDIA_API_KEY'],
    ['cloudflare', 'D1/R2 bindings', 'env.DB and env.R2 bindings', 'DB'],
  ];
  for (const [key, label, requires, envKey] of paymentProviders) {
    const present =
      key === 'cloudflare'
        ? Boolean(env.DB)
        : Boolean(String(env[envKey] ?? process.env[envKey] ?? '').trim());
    integrations.push({
      key,
      label,
      status: present ? 'connected' : 'unavailable',
      detail: present
        ? `${label} credentials are present in this runtime.`
        : `${label} is not configured in this runtime, so its actions are refused rather than faked.`,
      requires,
    });
  }

  const recentAudit = await listAudit(db, orgId, { limit: 200 });
  const failure = recentAudit.find((row) => row.outcome === 'failed');

  return {
    generatedAt: new Date(now).toISOString(),
    orgId,
    storage: {
      dialect: db.dialect,
      location: db.location,
      migrationsApplied: await count('SELECT COUNT(*) AS n FROM schema_migrations'),
      tenantStateVersion: meta?.version ?? null,
      tenantStateUpdatedAt: meta?.updatedAt ?? null,
    },
    integrations,
    retries: {
      providerEvents: await count('SELECT COUNT(*) AS n FROM provider_events WHERE org_id = ?', orgId),
      duplicateDeliveries: await count(
        `SELECT COUNT(*) AS n FROM provider_events WHERE org_id = ? AND status = 'duplicate'`,
        orgId,
      ),
      outOfOrder: await count(
        `SELECT COUNT(*) AS n FROM provider_events WHERE org_id = ? AND status = 'out_of_order'`,
        orgId,
      ),
      failed: await count(
        `SELECT COUNT(*) AS n FROM provider_events WHERE org_id = ? AND status = 'failed'`,
        orgId,
      ),
      pendingJobs: await count(
        `SELECT COUNT(*) AS n FROM outbound_jobs WHERE org_id = ? AND status IN ('queued','retrying')`,
        orgId,
      ),
      lastError: failure ? { action: failure.action, at: failure.created_at } : null,
    },
  };
}

export { loadTenantState };

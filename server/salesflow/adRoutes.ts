import type { Express } from 'express';
import { recordAdSpend, recordAdsenseEarning } from './analytics.ts';
import { flowBody as bodyOf, type createSalesFlowRunner } from './routeExecution.ts';
import { flow, normalizeCurrency } from './state.ts';

function origin(value: unknown): 'estimate' | 'api' | 'manual' {
  return value === 'api' || value === 'estimate' ? value : 'manual';
}

export function registerAdRevenueRoutes(app: Express, run: ReturnType<typeof createSalesFlowRunner>): void {
  // ---- Ad revenue: publisher earnings and paid spend stay separate -----------------
  app.get('/api/flow/ad-revenue', async (req, res) =>
    run(req, res, 'ads.read', (state) => {
      const store = flow(state);
      return {
        body: {
          config: store.flowAdConfig,
          adsenseEarnings: store.adsenseEarnings,
          adSpend: store.adSpend,
          note: 'AdSense publisher earnings and Google Ads spend are stored and reported separately.',
        },
      };
    }),
  );

  app.patch('/api/flow/ad-revenue/config', async (req, res) =>
    run(
      req,
      res,
      'ads.update',
      (state) => {
        const body = bodyOf(req);
        const config = flow(state).flowAdConfig;
        const adsense = (body.adsense || {}) as Record<string, unknown>;
        const googleAds = (body.googleAds || {}) as Record<string, unknown>;
        const placement = (body.placement || {}) as Record<string, unknown>;
        const origins = ['none', 'estimate', 'api', 'manual'];

        if (typeof adsense.publisherId === 'string')
          config.adsense.publisherId = adsense.publisherId.trim().slice(0, 60);
        if (typeof adsense.siteId === 'string') config.adsense.siteId = adsense.siteId.trim().slice(0, 60);
        if (typeof adsense.earningsSource === 'string' && origins.includes(adsense.earningsSource)) {
          config.adsense.earningsSource = adsense.earningsSource as typeof config.adsense.earningsSource;
        }
        if (Number.isFinite(Number(adsense.reportDelayDays))) {
          config.adsense.reportDelayDays = Math.max(
            0,
            Math.min(90, Math.round(Number(adsense.reportDelayDays))),
          );
        }
        if (typeof googleAds.customerId === 'string')
          config.googleAds.customerId = googleAds.customerId.trim().slice(0, 60);
        if (googleAds.hasPaidCampaigns !== undefined)
          config.googleAds.hasPaidCampaigns = Boolean(googleAds.hasPaidCampaigns);
        if (typeof googleAds.spendSource === 'string' && origins.includes(googleAds.spendSource)) {
          config.googleAds.spendSource = googleAds.spendSource as typeof config.googleAds.spendSource;
        }
        if (Number.isFinite(Number(googleAds.reportDelayDays))) {
          config.googleAds.reportDelayDays = Math.max(
            0,
            Math.min(90, Math.round(Number(googleAds.reportDelayDays))),
          );
        }
        if (Array.isArray(placement.publicPageAllowlist)) {
          config.placement.publicPageAllowlist = placement.publicPageAllowlist
            .filter((path): path is string => typeof path === 'string' && path.startsWith('/'))
            .map((path) => path.slice(0, 120))
            .slice(0, 40);
        }
        // Ads stay off: turning on live ad delivery is a separate, explicitly approved step.
        config.adsense.enabled = false;
        config.googleAds.enabled = false;
        config.adsense.status =
          config.adsense.publisherId || config.adsense.siteId ? 'connected' : 'disconnected';
        config.googleAds.status = config.googleAds.customerId ? 'connected' : 'disconnected';
        return {
          body: {
            config,
            adsDisabled: true,
            note: 'Ad slots remain disabled: activating live ads needs explicit approval.',
          },
        };
      },
      { write: true, audit: { action: 'ads.config_updated', targetType: 'ads_config' } },
    ),
  );

  app.post('/api/flow/ad-revenue/adsense', async (req, res) =>
    run(
      req,
      res,
      'ads.record',
      (state) => {
        const body = bodyOf(req);
        const day = typeof body.day === 'string' ? body.day.slice(0, 10) : '';
        const revenue = Number(body.revenue);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day))
          return { status: 400, body: { error: 'day must be YYYY-MM-DD.' } };
        if (!Number.isFinite(revenue) || revenue < 0 || revenue > 1e9) {
          return { status: 400, body: { error: 'revenue must be a non-negative number.' } };
        }
        const { snapshot, replaced } = recordAdsenseEarning(state, {
          day,
          revenue,
          currency: normalizeCurrency(body.currency),
          impressions: body.impressions === undefined ? undefined : Number(body.impressions),
          clicks: body.clicks === undefined ? undefined : Number(body.clicks),
          source: origin(body.source),
          demo: Boolean(body.demo),
        });
        return { status: replaced ? 200 : 201, body: { snapshot, replaced } };
      },
      { write: true },
    ),
  );

  app.post('/api/flow/ad-revenue/spend', async (req, res) =>
    run(
      req,
      res,
      'ads.record',
      (state) => {
        const body = bodyOf(req);
        const day = typeof body.day === 'string' ? body.day.slice(0, 10) : '';
        const spend = Number(body.spend);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day))
          return { status: 400, body: { error: 'day must be YYYY-MM-DD.' } };
        if (!Number.isFinite(spend) || spend < 0 || spend > 1e9) {
          return { status: 400, body: { error: 'spend must be a non-negative number.' } };
        }
        const { snapshot, replaced } = recordAdSpend(state, {
          day,
          spend,
          currency: normalizeCurrency(body.currency),
          campaign: typeof body.campaign === 'string' ? body.campaign : undefined,
          source: origin(body.source),
          demo: Boolean(body.demo),
        });
        return { status: replaced ? 200 : 201, body: { snapshot, replaced } };
      },
      { write: true },
    ),
  );
}

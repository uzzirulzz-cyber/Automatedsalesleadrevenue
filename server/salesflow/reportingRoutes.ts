import type { Express } from 'express';
import { buildReport } from '../salesagent/report.ts';
import type { RouteContext } from '../routes/context.ts';
import {
  recordAdSpend,
  recordAdsenseEarning,
  recordFunnelEvent,
  sanitizeFunnelPayload,
} from './analytics.ts';
import { seedDemoPipeline } from './demo.ts';
import { revenueSummary } from './revenue.ts';
import { bodyOf } from './routeHelpers.ts';
import type { FlowRouteRunner } from './routeRunner.ts';
import { dayOf, flow, normalizeCurrency } from './state.ts';

function origin(value: unknown): 'estimate' | 'api' | 'manual' {
  return value === 'api' || value === 'estimate' ? value : 'manual';
}

export function registerReportingRoutes(app: Express, run: FlowRouteRunner, ctx: RouteContext): void {
  // ---- Revenue reporting -----------------------------------------------------------
  app.get('/api/flow/revenue', async (req, res) =>
    run(req, res, 'revenue.read', (state) => {
      const text = (key: string) =>
        typeof req.query[key] === 'string' && req.query[key] ? String(req.query[key]) : undefined;
      return {
        body: revenueSummary(state, {
          from: text('from'),
          to: text('to'),
          source: text('source'),
          repId: text('repId'),
          // Production metrics exclude synthetic activity unless it is explicitly requested.
          includeDemo: text('includeDemo') === 'true',
        }),
      };
    }),
  );

  // ---- Aggregate funnel analytics -------------------------------------------------
  app.post('/api/flow/analytics/events', async (req, res) =>
    run(
      req,
      res,
      null,
      (state) => {
        const sanitized = sanitizeFunnelPayload(req.body);
        if (!sanitized.ok)
          return { status: 400, body: { error: sanitized.error, droppedKeys: sanitized.dropped } };
        const stored = recordFunnelEvent(state, sanitized.data);
        return {
          status: 201,
          body: { eventId: stored.id, event: stored.event, droppedKeys: sanitized.dropped },
        };
      },
      { write: true },
    ),
  );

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

  // ---- Existing sales-agent reuse --------------------------------------------------
  app.get('/api/flow/agent-report', async (req, res) =>
    run(req, res, 'revenue.read', async () => {
      const env = ctx.salesEnv;
      if (!env?.DB) {
        return {
          body: {
            status: 'unavailable',
            reason: 'The AI sales-agent rail runs on D1 bindings; this runtime has no D1 attached.',
            fallback: 'Use GET /api/flow/revenue for CRM-side reporting.',
          },
        };
      }
      const date = typeof req.query.date === 'string' ? req.query.date : undefined;
      const report = await buildReport(env, date || dayOf());
      return { body: { status: 'ok', markdown: report.markdown, data: report.data } };
    }),
  );

  // ---- Synthetic demo data ----------------------------------------------------------
  app.post('/api/flow/demo/seed', async (req, res) =>
    run(
      req,
      res,
      'demo.seed',
      (state) => {
        const body = bodyOf(req);
        const seeded = seedDemoPipeline(state, {
          reps: Number(body.reps) || 2,
          leadsPerRep: Number(body.leadsPerRep) || 3,
          includePayment: body.includePayment !== false,
        });
        return {
          body: {
            ...seeded,
            note: 'Seeded rows are labelled demo:true and are excluded from production metrics unless includeDemo=true.',
          },
        };
      },
      { write: true, audit: { action: 'demo.seeded', targetType: 'tenant_state' } },
    ),
  );
}

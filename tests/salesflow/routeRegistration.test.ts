import type { Express } from 'express';
import { describe, expect, it } from 'vitest';
import type { RouteContext } from '../../server/routes/context.ts';
import { registerSalesFlowRoutes } from '../../server/salesflow/routes.ts';

describe('Salesflow route registration', () => {
  it('registers every existing API method and path exactly once', () => {
    const registrations: string[] = [];
    const register = (method: string) => (path: string) => {
      registrations.push(`${method} ${path}`);
    };
    const app = {
      get: register('GET'),
      post: register('POST'),
      patch: register('PATCH'),
    } as unknown as Express;
    registerSalesFlowRoutes(app, { salesEnv: {} } as RouteContext);

    expect(registrations.sort()).toEqual([
      'GET /api/flow/ad-revenue',
      'GET /api/flow/agent-report',
      'GET /api/flow/assignment/rules',
      'GET /api/flow/deals/:id',
      'GET /api/flow/outreach/drafts',
      'GET /api/flow/queue',
      'GET /api/flow/reps',
      'GET /api/flow/revenue',
      'PATCH /api/flow/ad-revenue/config',
      'PATCH /api/flow/deals/:id/terms',
      'PATCH /api/flow/quotes/:id',
      'POST /api/flow/ad-revenue/adsense',
      'POST /api/flow/ad-revenue/spend',
      'POST /api/flow/analytics/events',
      'POST /api/flow/checkout',
      'POST /api/flow/deals/:id/assign',
      'POST /api/flow/deals/:id/next-action',
      'POST /api/flow/deals/:id/stage',
      'POST /api/flow/demo/seed',
      'POST /api/flow/leads/:id/opt-out',
      'POST /api/flow/leads/:id/score',
      'POST /api/flow/leads/capture',
      'POST /api/flow/leads/import',
      'POST /api/flow/outreach/drafts',
      'POST /api/flow/outreach/drafts/:id/approve',
      'POST /api/flow/outreach/drafts/:id/mark-sent',
      'POST /api/flow/outreach/drafts/:id/reject',
      'POST /api/flow/payments',
      'POST /api/flow/payments/:id/refund',
      'POST /api/flow/quotes',
      'POST /api/flow/quotes/:id/approve',
      'POST /api/flow/quotes/:id/send',
      'POST /api/flow/quotes/expire-check',
      'POST /api/flow/reps',
      'POST /api/flow/webhooks/polar',
    ]);
  });
});

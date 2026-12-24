// server/salesflow/routes.ts — tenant-scoped operator API for the lead-to-revenue
// workflow. Mounted under /api/flow/* (not /api/sales/*, which is exempt from operator
// auth because it carries its own Bearer check).
//
// Every route resolves an authenticated principal, derives the organization from that
// principal's membership (never from client input alone), checks one RBAC permission,
// loads only that organization's state document, and records authorization-relevant
// actions in the audit trail.

import type { Express } from 'express';
import { getRelationalDb } from '../db/relational.ts';
import type { RouteContext } from '../routes/context.ts';
import { registerPaymentRoutes } from './paymentRoutes.ts';
import { registerPipelineRoutes } from './pipelineRoutes.ts';
import { registerQuoteOutreachRoutes } from './quoteOutreachRoutes.ts';
import { registerReportingRoutes } from './reportingRoutes.ts';
import { createFlowRouteRunner } from './routeRunner.ts';

// Preserve the existing public exports for callers and regression tests.
export { markProviderEvent, recordProviderEvent, type LedgerResult } from './providerEvents.ts';
export { errorStatus } from './routeHelpers.ts';

export function registerSalesFlowRoutes(app: Express, ctx: RouteContext): void {
  const db = () => getRelationalDb(ctx.salesEnv);
  const run = createFlowRouteRunner(ctx, db);
  registerPipelineRoutes(app, run);
  registerQuoteOutreachRoutes(app, run, ctx);
  registerPaymentRoutes(app, run, ctx, db);
  registerReportingRoutes(app, run, ctx);
}

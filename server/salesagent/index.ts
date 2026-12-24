// server/salesagent/index.ts — barrel re-export for backward compatibility
// Phase 1: server/salesagent.ts was split into focused modules under this directory.
// The public API (registerSalesAgentRoutes, initSalesAgentTables) is unchanged.

export { registerSalesAgentRoutes } from './routes.ts';
export { initSalesAgentTables } from './migrations.ts';

// Internal modules (for advanced consumers)
export type { Env, Product, Comp, Task } from './types.ts';
export { LEVEL, LEVEL_NAME, MAXP, DISCOUNT_LIMIT, USDT_TRC20_CONTRACT, B58 } from './types.ts';
export { loadCatalog, getCatalog, bySku } from './catalog.ts';
export { scoreLead, firstName } from './scoring.ts';
export { buildDraft, senderBlock, footer } from './drafts.ts';
export { buildQueue, dayOf, nowIso, uid, num } from './queue.ts';
export { sendApproved, markSent } from './sending.ts';
export { verifyUsdt, checkPayment, checkPendingPayments } from './payments.ts';
export { buildReport, morningCycle, eveningCycle, siteCheck, pct } from './report.ts';

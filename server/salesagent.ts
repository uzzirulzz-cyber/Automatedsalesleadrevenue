// server/salesagent.ts — re-export from focused modules under server/salesagent/
// Phase 1: monolithic 1,167-line file split into type-scoped modules.
// Public API (registerSalesAgentRoutes, initSalesAgentTables) is unchanged.
export { registerSalesAgentRoutes, initSalesAgentTables } from './salesagent/index.ts';

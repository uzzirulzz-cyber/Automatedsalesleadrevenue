// Cloudflare Worker entry point (wrangler.toml: main = "worker.ts").
// The PIN-gate session helpers live in server/worker/auth.ts, the login page
// rendering in server/worker/loginPage.ts, and the request dispatch logic in
// server/worker/handler.ts. This file stays the thin composition entry.

import { handleFetch } from './server/worker/handler.ts';
import { runScheduledOpportunityQualification } from './server/worker/opportunityQualification.ts';
import { runLegacyReconciliation } from './server/worker/legacyReconcile.ts';
import { runSpecializedWorkers } from './server/worker/specializedWorkers.ts';

export default {
  scheduled(_event: unknown, env: CloudflareWorkerEnvironment, ctx: CloudflareExecutionContextLike): void {
    ctx.waitUntil(
      Promise.all([
        runLegacyReconciliation(env),
        runScheduledOpportunityQualification(env),
        runSpecializedWorkers(env),
      ]).then(() => undefined),
    );
  },
  async fetch(
    request: Request,
    env: CloudflareWorkerEnvironment,
    ctx: CloudflareExecutionContextLike,
  ): Promise<Response> {
    return handleFetch(request, env, ctx);
  },
};

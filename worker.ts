// Cloudflare Worker entry point (wrangler.toml: main = "worker.ts").
// The PIN-gate session helpers live in server/worker/auth.ts, the login page
// rendering in server/worker/loginPage.ts, and the request dispatch logic in
// server/worker/handler.ts. This file stays the thin composition entry.

import { handleFetch } from './server/worker/handler.ts';

export default {
  async fetch(
    request: Request,
    env: CloudflareWorkerEnvironment,
    ctx: CloudflareExecutionContextLike,
  ): Promise<Response> {
    return handleFetch(request, env, ctx);
  },
};

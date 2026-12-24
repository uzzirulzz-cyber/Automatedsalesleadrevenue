import crypto from 'node:crypto';
import cookieParser from 'cookie-parser';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import path from 'path';
import { initSalesAgentTables, registerSalesAgentRoutes } from './salesagent.ts';
import { initPromptTables, PromptStore, PromptService, registerPromptRoutes } from './prompts.ts';
import { createRouteContext } from './routes/context.ts';
import { registerCoreRoutes } from './routes/core.ts';
import { registerFinanceRoutes } from './routes/finance.ts';
import { registerCrmRoutes } from './routes/crm.ts';
import { registerWhatsAppRoutes } from './routes/whatsapp.ts';
import { registerAiRoutes } from './routes/ai.ts';
import { registerAuthRoutes } from './routes/auth.ts';
import { registerCloudflareRoutes } from './routes/cloudflare.ts';
import { registerMetaRoutes } from './routes/meta.ts';
import { registerCommunicationsRoutes } from './routes/communications.ts';
import { registerPolarRoutes } from './routes/polar.ts';
import { registerStorefrontRoutes } from './routes/storefront.ts';
import { registerQatomRoutes } from './routes/qatom.ts';
import { registerDomainRoutes } from './routes/domains.ts';
import { registerAdsenseRoutes } from './routes/adsense.ts';
import { registerSalesFlowRoutes } from './salesflow/index.ts';
import { enforceApiOrigin } from './originGuard.ts';
import { enforceOperatorAuth } from './operatorAuth.ts';
import { applyMigrations, getRelationalDb } from './db/relational.ts';
import { ensureTenantState } from './tenant/store.ts';
import { bootstrapTenantFoundation } from './tenant/identity.ts';
import { registerTenantRoutes } from './tenant/routes.ts';

export const PORT = Number(process.env.PORT) || 3000;
export const isProd = process.env.NODE_ENV === 'production';

let appInstance: Express | null = null;
let appPromise: Promise<Express> | null = null;

export async function getExpressApp(cfEnv: any = null): Promise<Express> {
  if (!appInstance) {
    if (!appPromise) {
      appPromise = createApp(cfEnv);
    }
    appInstance = await appPromise;
  }
  return appInstance;
}

async function createApp(cfEnv: any = null): Promise<Express> {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );

  // pino-http is a Node-only dev logger; Cloudflare Workers handle logging natively.
  if (process.env.CLOUDFLARE_WORKER !== 'true') {
    const pinoHttp = (await import('pino-http')).default;
    app.use(
      pinoHttp({
        // The middleware stays mounted in tests because it assigns x-request-id, but its
        // per-request stdout writes race vitest's worker teardown and surface as
        // EnvironmentTeardownError; silence them under test instead of dropping the layer.
        level: process.env.NODE_ENV === 'test' ? 'silent' : 'info',
        redact: {
          paths: ['req.url', 'req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
          censor: '[REDACTED]',
        },
        genReqId(request, response) {
          const existing = request.headers['x-request-id'];
          const requestId =
            typeof existing === 'string' && existing.length > 0 ? existing : crypto.randomUUID();
          response.setHeader('x-request-id', requestId);
          return requestId;
        },
      }),
    );
  }
  app.use(
    express.json({
      limit: '1mb',
      // Capture the exact request bytes for webhook endpoints so inbound
      // signatures can be verified over the raw payload (not a re-serialization).
      verify: (req, _res, buf) => {
        if (
          typeof req.url === 'string' &&
          (req.url.startsWith('/api/communications/webhooks') ||
            req.url.startsWith('/api/lp/webhooks/meta') ||
            req.url.startsWith('/api/polar/webhook') ||
            req.url.startsWith('/api/flow/webhooks/'))
        ) {
          (req as any).rawBody = buf.toString('utf8');
        }
      },
    }),
  );
  app.use(cookieParser());

  app.use(
    '/api',
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: 300,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      skip: (request) => request.path === '/health',
    }),
  );

  // CSRF hardening: reject cross-site browser requests (Origin/Referer) on
  // mutating /api routes. Non-browser clients (no Origin header) and the
  // signature-verified webhook endpoints pass through.
  app.use('/api', enforceApiOrigin);

  // B2: authenticate mutating /api routes on Node/Vercel/Docker deployments
  // (the Worker entrypoint gates everything behind the site-PIN layer).
  app.use('/api', enforceOperatorAuth);

  // Sales agent: D1-backed when running as a Worker (bindings passed in via env),
  // file-backed/local otherwise. Tables + routes are registered before the
  // app can serve, awaited so the first request never sees a missing schema.
  const salesEnv: any = cfEnv ?? (process.env as any);
  if (salesEnv?.DB) {
    await initSalesAgentTables(salesEnv);
    await registerSalesAgentRoutes(app, salesEnv);

    // AI prompt versioning / evaluation / rollout / rollback.
    const promptStore = new PromptStore(salesEnv.DB);
    const promptService = new PromptService(promptStore);
    await initPromptTables(salesEnv.DB);
    registerPromptRoutes(app, promptService);
  }

  // Never serve sensitive raw OAuth/credential JSON attachments from /public/assets/aistudio
  app.use((req, res, next) => {
    if (/\/assets\/aistudio\/client_secret/i.test(req.path)) {
      return res.status(403).json({ error: 'Forbidden credential artifact path.' });
    }
    return next();
  });

  const ctx = createRouteContext(salesEnv);

  // Enterprise control plane: organizations, users, roles, invitations, audit trail and
  // tenant-scoped state. Migrations run here for the local SQLite path; D1 migrations are
  // applied by wrangler and this call is a no-op when a D1 binding is present.
  const tenantDb = getRelationalDb(salesEnv);
  try {
    await applyMigrations(tenantDb);
    const foundation = await bootstrapTenantFoundation(tenantDb, {
      ownerEmail: process.env.OWNER_EMAIL,
      adminToken: process.env.ADMIN_TOKEN ? String(process.env.ADMIN_TOKEN) : undefined,
    });
    // Adopt the pre-existing single-workspace document as the default organization's state
    // so current data and workflows keep working after isolation is switched on.
    const { loadDb } = await import('./db.ts');
    const legacy = await loadDb();
    await ensureTenantState(tenantDb, foundation.orgId, JSON.stringify(legacy));
  } catch (error) {
    // A missing or un-migrated control plane must degrade the tenant features only. Letting
    // this throw would stop the Worker (and the existing CRM screens) from booting at all.
    console.error(
      '[tenant] control plane unavailable; /api/tenant and /api/flow will return 503 until migrations are applied:',
      (error as Error).message,
    );
  }

  // Domain route modules. Registration order preserves the original route
  // table of the former monolithic createApp().
  registerCoreRoutes(app, ctx);
  registerFinanceRoutes(app, ctx);
  registerCrmRoutes(app, ctx);
  registerWhatsAppRoutes(app, ctx);
  registerAiRoutes(app, ctx);
  registerAuthRoutes(app, ctx);
  registerCloudflareRoutes(app, ctx);
  registerMetaRoutes(app, ctx);
  registerCommunicationsRoutes(app, ctx);
  registerPolarRoutes(app, ctx);
  registerStorefrontRoutes(app, ctx);
  registerQatomRoutes(app, ctx);
  registerDomainRoutes(app, ctx);
  registerAdsenseRoutes(app, ctx);
  registerSalesFlowRoutes(app, ctx);
  registerTenantRoutes(app, salesEnv);

  // Central JSON error boundary. Provider-specific handlers remain responsible
  // for translating external service responses before they reach this layer.
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const error = err instanceof Error ? err : new Error('Unexpected server error');
    // pino-http is intentionally disabled inside Cloudflare Workers; never
    // dereference req.log unconditionally or the error handler itself will throw
    // and Cloudflare will surface an opaque 1101 instead of the original failure.
    if (typeof (req as any).log?.error === 'function') {
      (req as any).log.error({ err: error, path: req.path }, 'Unhandled request error');
    } else {
      console.error('[HTTP] Unhandled request error:', {
        message: error.message,
        stack: error.stack,
        path: req.path,
      });
    }
    res.status(500).json({
      error: {
        code: 'internal_error',
        message: isProd ? 'An unexpected server error occurred.' : error.message,
      },
    });
  });

  // Frontend middleware / static dist
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route not found.' });
  });

  // A Worker has no filesystem and no Vite dev server: the SPA is served by the Assets
  // binding (server/worker/handler.ts falls through to env.ASSETS.fetch). NODE_ENV from
  // wrangler [vars] is not guaranteed to be readable at module-eval time, so the runtime
  // is decided from the Assets binding, which only exists when static assets serve the app
  // (a D1 binding alone does not: local dev and tests attach one while still using Vite).
  const isWorkerRuntime = Boolean(salesEnv?.ASSETS) || process.env.CLOUDFLARE_WORKER === 'true';

  if (!isWorkerRuntime) {
    if (!isProd) {
      const vitePackage = 'vite';
      const { createServer } = await import(vitePackage);
      const vite = await createServer({
        server: { middlewareMode: true },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } else {
      const distDir = path.resolve(process.cwd(), 'dist');
      app.use(express.static(distDir));
      app.get('*', async (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  return app;
}

export async function startLocalServer(): Promise<Express> {
  const app = await getExpressApp(null);

  // Autonomous agents are intentionally not started by the HTTP server.
  // Current agent implementations still contain simulated discovery, payment and
  // acceptance paths. Keep them dormant until real provider-backed, audited flows
  // and durable scheduling are implemented and independently tested.
  console.log('[Server] Autonomous agents remain disabled pending production-safe integrations.');

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`PLAYBEAT GLOBAL ECOSYSTEM server running on http://0.0.0.0:${PORT}`);
  });

  // Graceful shutdown
  const shutdown = async () => {
    console.log('[Server] Shutting down...');
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  return app;
}

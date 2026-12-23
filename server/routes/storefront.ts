import type { Express } from 'express';
import { appendAudit, loadDb, saveDb } from '../db.ts';
import { getVerifiedStorefrontOverview, queryVerifiedStorefrontProducts } from '../storefront.ts';
import type { RouteContext } from './context.ts';

/**
 * Verified storefront catalog routes (Cloudflare KV pb:catalog:v1 + GitHub
 * uzzirulzz-cyber/storefulhistorylnew). Handlers extracted verbatim from the
 * former createApp() in server.ts.
 */
export function registerStorefrontRoutes(app: Express, _ctx: RouteContext): void {
  app.get('/api/storefront/overview', async (_req, res) => {
    try {
      const overview = await getVerifiedStorefrontOverview(false);
      return res.json(overview);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Storefront verification failed.' });
    }
  });

  app.post('/api/storefront/sync', async (_req, res) => {
    try {
      const overview = await getVerifiedStorefrontOverview(true);
      const dbState = await loadDb();
      appendAudit(
        dbState,
        'Storefront Sync',
        `Verified ${overview.counts.digitalProducts} digital SKUs & ${overview.counts.businessServices} services from ${overview.github.repo}`,
      );
      await saveDb(dbState);
      return res.json(overview);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Storefront refresh failed.' });
    }
  });

  app.get('/api/storefront/catalog', async (req, res) => {
    try {
      const q = typeof req.query['q'] === 'string' ? req.query['q'] : '';
      const category = typeof req.query['category'] === 'string' ? req.query['category'] : 'all';
      const maxPriceRaw = Number(req.query['maxPriceUsd']);
      const limit = Number(req.query['limit']) || 24;
      const offset = Number(req.query['offset']) || 0;
      const result = await queryVerifiedStorefrontProducts({
        q,
        category,
        ...(Number.isFinite(maxPriceRaw) && maxPriceRaw > 0 ? { maxPriceUsd: maxPriceRaw } : {}),
        limit,
        offset,
      });
      return res.json(result);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Catalog query failed.' });
    }
  });
}

import type { Express } from 'express';
import { appendAudit, loadDb, saveDb } from '../db.ts';
import { getVerifiedStorefrontOverview, queryVerifiedStorefrontProducts } from '../storefront.ts';
import { validate } from '../validation.ts';
import { storefrontCatalogQuery } from '../schemas/storefront.ts';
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

  app.get(
    '/api/storefront/catalog',
    validate('query', storefrontCatalogQuery),
    async (req, res) => {
      try {
        const { q, category, maxPriceUsd, limit, offset } = req.validated!.query as {
          q: string;
          category: string;
          maxPriceUsd?: number;
          limit: number;
          offset: number;
        };
        const result = await queryVerifiedStorefrontProducts({
          q,
          category,
          ...(maxPriceUsd !== undefined ? { maxPriceUsd } : {}),
          limit,
          offset,
        });
        return res.json(result);
      } catch (err: any) {
        return res.status(500).json({ error: err?.message || 'Catalog query failed.' });
      }
    },
  );
}

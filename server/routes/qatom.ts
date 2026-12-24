import type { Express, Request, Response } from 'express';
import { appendAudit, loadDb, saveDb } from '../db.ts';
import { getAppUrl } from '../oauthHelpers.ts';
import { generateQatomLlmsTxt, getQatomOverview, verifyQatomFulfilmentBearer } from '../qatom.ts';
import { loadVerifiedStorefrontCatalog, queryVerifiedStorefrontProducts } from '../storefront.ts';
import { validate } from '../validation.ts';
import {
  qatomCatalogSearchInput,
  qatomFeedbackBody,
  qatomServiceQuoteBody,
  qatomSkuVerifyBody,
} from '../schemas/qatom.ts';
import type { RouteContext } from './context.ts';

/**
 * Qatom agentic commerce routes (qatom.ai / pay.m.todaq.net /
 * mcp.m.todaq.net) and /llms.txt. Handlers extracted verbatim from the
 * former createApp() in server.ts.
 */
export function registerQatomRoutes(app: Express, _ctx: RouteContext): void {
  app.get('/llms.txt', async (_req, res) => {
    try {
      const text = await generateQatomLlmsTxt(getAppUrl());
      return res
        .status(200)
        .set('Cache-Control', 'public, max-age=120')
        .type('text/plain; charset=utf-8')
        .send(text);
    } catch (err: any) {
      return res
        .status(500)
        .type('text/plain')
        .send(`Error generating llms.txt: ${err?.message || 'Unknown'}`);
    }
  });

  app.get('/api/qatom/overview', async (_req, res) => {
    try {
      const overview = await getQatomOverview(getAppUrl());
      return res.json(overview);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Qatom overview failed.' });
    }
  });

  const handleQatomCatalogSearch = async (req: Request, res: Response) => {
    try {
      const input =
        req.method === 'GET' ? (req.validated!.query as Record<string, unknown>) : (req.validated!.body as Record<string, unknown>);
      const allowed = new Set(['query', 'kind', 'max_price_usd', 'limit']);
      const unknown = Object.keys(input).filter((k) => !allowed.has(k));
      if (unknown.length > 0) {
        return res.status(400).json({
          error: {
            code: 'unknown_parameter',
            message: `Unsupported parameter(s): ${unknown.join(', ')}`,
            accepts: Array.from(allowed),
          },
        });
      }

      const queryStr = typeof input['query'] === 'string' ? input['query'].trim() : '';
      const kind = typeof input['kind'] === 'string' ? input['kind'].trim().toLowerCase() : 'digital';
      const limit = Math.min(Math.max(Number(input['limit']) || 8, 1), 25);
      const maxPrice = Number(input['max_price_usd']);

      const catalog = await loadVerifiedStorefrontCatalog(false);

      if (kind === 'services') {
        const services = catalog.businessServices
          .filter((s) => {
            if (Number.isFinite(maxPrice) && maxPrice > 0 && s.optionalUsd > maxPrice) return false;
            if (!queryStr) return true;
            return `${s.name} ${s.sku} ${s.category} ${s.shortDescription}`
              .toLowerCase()
              .includes(queryStr.toLowerCase());
          })
          .slice(0, limit);
        return res.json({
          result: { kind: 'services', count: services.length, items: services },
          summary: `Returned ${services.length} verified PlayBeat business services.`,
          inputs: { query: queryStr, kind, limit },
        });
      }

      if (kind === 'livetv') {
        const channels = catalog.liveTvChannels
          .filter((c) => {
            if (!queryStr) return true;
            return `${c.name} ${c.category} ${c.country} ${c.tagline}`
              .toLowerCase()
              .includes(queryStr.toLowerCase());
          })
          .slice(0, limit);
        return res.json({
          result: { kind: 'livetv', count: channels.length, items: channels },
          summary: `Returned ${channels.length} verified PlayBeat LIVE TV channels.`,
          inputs: { query: queryStr, kind, limit },
        });
      }

      const found = await queryVerifiedStorefrontProducts({
        q: queryStr,
        ...(Number.isFinite(maxPrice) && maxPrice > 0 ? { maxPriceUsd: maxPrice } : {}),
        limit,
        offset: 0,
      });

      return res.json({
        result: {
          kind: 'digital',
          totalMatches: found.total,
          count: found.items.length,
          items: found.items.map((item) => ({
            sku: item.sku,
            publicCode: item.publicCode,
            name: item.name,
            platform: item.platform,
            category: item.category,
            priceUsd: item.priceUsd,
            pricePkr: item.pricePkr,
            stockStatus: item.stockStatus,
            productUrl: item.productUrl,
            source: item.source,
          })),
        },
        summary: `Found ${found.total} verified digital catalog products (${found.items.length} shown).`,
        inputs: { query: queryStr, kind: 'digital', limit },
      });
    } catch (err: any) {
      return res
        .status(500)
        .json({ error: { code: 'internal_error', message: err?.message || 'Catalog search error' } });
    }
  };

  app.get(
    '/api/qatom/catalog-search',
    validate('query', qatomCatalogSearchInput),
    handleQatomCatalogSearch,
  );
  app.post(
    '/api/qatom/catalog-search',
    validate('body', qatomCatalogSearchInput),
    handleQatomCatalogSearch,
  );

  app.post(
    '/api/qatom/feedback',
    validate('body', qatomFeedbackBody),
    async (req, res) => {
      const { message, rating } = req.validated!.body as { message: string; rating: number };
      const dbState = await loadDb();
      appendAudit(dbState, 'Qatom Agent Feedback', `[${rating}/5] ${message.slice(0, 140)}`);
      await saveDb(dbState);

      return res.status(201).json({
        result: {
          recorded: true,
          rating,
          message,
          recordedAt: new Date().toISOString(),
        },
        summary: `Feedback recorded (${rating}/5). Thank you for helping PlayBeat Digital improve.`,
      });
    },
  );

  app.post(
    '/api/qatom/fulfil/service-quote',
    validate('body', qatomServiceQuoteBody),
    async (req, res) => {
      const authCheck = verifyQatomFulfilmentBearer(req.headers.authorization);
      if (!authCheck.ok) {
        return res.status(401).json({ error: { code: 'unauthorized', message: authCheck.reason } });
      }

      const { sku, company_name, currency } = req.validated!.body as {
        sku: string;
        company_name: string;
        currency: 'USD' | 'PKR';
      };

      const catalog = await loadVerifiedStorefrontCatalog(false);
      const service = catalog.businessServices.find(
        (s) => s.sku.toLowerCase() === sku.toLowerCase() || s.id.toLowerCase() === sku.toLowerCase(),
      );
      if (!service) {
        return res.status(404).json({
          error: { code: 'not_found', message: `No confirmed PlayBeat service found for SKU "${sku}".` },
        });
      }

      const quoteId = `PB-QATOM-${Date.now().toString(36).toUpperCase()}`;
      const dbState = await loadDb();
      appendAudit(
        dbState,
        'Qatom Fulfilment',
        `Issued Qatom quote ${quoteId} for ${service.sku} (${company_name})`,
      );
      await saveDb(dbState);

      return res.json({
        result: {
          quoteId,
          issuedTo: company_name,
          sku: service.sku,
          name: service.name,
          packageLevel: service.packageLevel,
          deliveryTime: service.deliveryTime,
          price: currency === 'PKR' ? service.recommendedPkr : service.optionalUsd,
          currency,
          deliverables: service.deliverables,
          source: service.source,
          issuedAt: new Date().toISOString(),
        },
        summary: `Issued verified quote ${quoteId} for ${service.name} (${currency} ${currency === 'PKR' ? service.recommendedPkr.toLocaleString() : service.optionalUsd.toLocaleString()}).`,
      });
    },
  );

  app.post(
    '/api/qatom/fulfil/sku-verify',
    validate('body', qatomSkuVerifyBody),
    async (req, res) => {
      const authCheck = verifyQatomFulfilmentBearer(req.headers.authorization);
      if (!authCheck.ok) {
        return res.status(401).json({ error: { code: 'unauthorized', message: authCheck.reason } });
      }

      const { sku } = req.validated!.body as { sku: string };

      const catalog = await loadVerifiedStorefrontCatalog(false);
      const product = catalog.digitalProducts.find(
        (p) => p.sku.toLowerCase() === sku.toLowerCase() || p.publicCode.toLowerCase() === sku.toLowerCase(),
      );
      if (!product) {
        return res.status(404).json({
          error: { code: 'not_found', message: `SKU "${sku}" not found in confirmed storefront catalog.` },
        });
      }

      return res.json({
        result: {
          sku: product.sku,
          publicCode: product.publicCode,
          name: product.name,
          platform: product.platform,
          region: product.region,
          priceUsd: product.priceUsd,
          pricePkr: product.pricePkr,
          stockCount: product.stockCount,
          stockStatus: product.stockStatus,
          supplierVerified: product.supplierVerified,
          source: product.source,
          verifiedAt: new Date().toISOString(),
        },
        summary: `${product.name} (${product.publicCode}) is ${product.stockStatus} at $${product.priceUsd.toFixed(2)} USD.`,
      });
    },
  );
}

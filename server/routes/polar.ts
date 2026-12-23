import type { Express } from 'express';
import { appendAudit, loadDb, saveDb } from '../db.ts';
import { getAppUrl } from '../oauthHelpers.ts';
import {
  createPolarCheckoutSession,
  createPolarVerifiedProduct,
  getPolarVerifiedOverview,
} from '../polar.ts';
import type { RouteContext } from './context.ts';

/**
 * Server-side Polar.sh verified gateway proxy routes.
 * Handlers extracted verbatim from the former createApp() in server.ts.
 */
export function registerPolarRoutes(app: Express, _ctx: RouteContext): void {
  app.get('/api/polar/overview', async (_req, res) => {
    try {
      const overview = await getPolarVerifiedOverview();
      return res.json(overview);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Polar verification failed.' });
    }
  });

  app.post('/api/polar/products', async (req, res) => {
    try {
      const { organizationId, name, description, priceUsdCents, recurringInterval } = req.body ?? {};
      const parsedInterval =
        recurringInterval === 'month' || recurringInterval === 'year' ? recurringInterval : null;
      const product = await createPolarVerifiedProduct({
        organizationId: String(organizationId || ''),
        name: String(name || ''),
        description: typeof description === 'string' ? description : undefined,
        priceUsdCents: Number(priceUsdCents),
        recurringInterval: parsedInterval,
      });
      const dbState = await loadDb();
      appendAudit(
        dbState,
        'Polar Gateway',
        `Published verified Polar product "${product.name}" (${product.id})`,
      );
      await saveDb(dbState);
      const overview = await getPolarVerifiedOverview();
      return res.status(201).json({ product, overview });
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || 'Failed to create Polar product.' });
    }
  });

  app.post('/api/polar/checkout', async (req, res) => {
    try {
      const productId = String(req.body?.productId || '').trim();
      const rawEmail = typeof req.body?.customerEmail === 'string' ? req.body.customerEmail.trim() : '';
      if (rawEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
        return res.status(400).json({ error: 'Invalid customer email format.' });
      }
      const successUrl = `${getAppUrl()}/?polar_checkout=success&checkout_id={CHECKOUT_ID}`;
      const session = await createPolarCheckoutSession({
        productId,
        successUrl,
        ...(rawEmail ? { customerEmail: rawEmail } : {}),
      });
      if (!session.url.startsWith('https://')) {
        throw new Error('Polar returned an invalid checkout URL.');
      }
      const dbState = await loadDb();
      appendAudit(
        dbState,
        'Polar Gateway',
        `Created verified Polar checkout ${session.id} for product ${productId}`,
      );
      await saveDb(dbState);
      return res.status(201).json(session);
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || 'Failed to create Polar checkout.' });
    }
  });
}

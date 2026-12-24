import type { Express } from 'express';
import { appendAudit, loadDb, saveDb } from '../db.ts';
import { getAppUrl } from '../oauthHelpers.ts';
import {
  createPolarCheckoutSession,
  createPolarVerifiedProduct,
  getPolarVerifiedOverview,
} from '../polar.ts';
import { validate } from '../validation.ts';
import { polarCheckoutBody, polarProductBody } from '../schemas/polar.ts';
import { acceptPolarWebhook } from '../polarWebhook.ts';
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

  /**
   * Inbound Polar.sh webhook (B5). Fail-closed: the `webhook-secret` header
   * must carry a valid HMAC-SHA256 of the raw body keyed by
   * POLAR_WEBHOOK_SECRET, and duplicate event ids inside the replay window
   * are rejected. Exempt from operator auth (cross-origin by design).
   */
  app.post('/api/polar/webhook', (req, res) => {
    try {
      const signature = req.headers['webhook-secret'] as string | undefined;
      const rawBody = (req as { rawBody?: string }).rawBody;
      const error = acceptPolarWebhook(
        { body: req.body, signature, rawBody },
        process.env as Record<string, string | undefined>,
      );
      if (error) {
        return res.status(400).json({ error });
      }
      const event = req.body as Record<string, unknown> | undefined;
      const type = event && typeof event['type'] === 'string' ? event['type'] : 'unknown';
      loadDb()
        .then((dbState) => {
          appendAudit(dbState, 'Polar Gateway', `Received verified Polar webhook event "${type}"`);
          return saveDb(dbState);
        })
        .catch(() => {
          /* audit persistence failure must not fail the webhook ack */
        });
      return res.json({ received: true });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Polar webhook processing failed.' });
    }
  });

  app.post(
    '/api/polar/products',
    validate('body', polarProductBody),
    async (req, res) => {
      try {
        const { organizationId, name, description, priceUsdCents, recurringInterval } =
          req.validated!.body as {
            organizationId: string;
            name: string;
            description?: string;
            priceUsdCents: number;
            recurringInterval?: 'month' | 'year';
          };
        const product = await createPolarVerifiedProduct({
          organizationId,
          name,
          description,
          priceUsdCents,
          recurringInterval,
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
    },
  );

  app.post(
    '/api/polar/checkout',
    validate('body', polarCheckoutBody),
    async (req, res) => {
      try {
        const { productId, customerEmail } = req.validated!.body as {
          productId: string;
          customerEmail?: string;
        };
        const successUrl = `${getAppUrl()}/?polar_checkout=success&checkout_id={CHECKOUT_ID}`;
        const session = await createPolarCheckoutSession({
          productId,
          successUrl,
          ...(customerEmail ? { customerEmail } : {}),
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
    },
  );
}

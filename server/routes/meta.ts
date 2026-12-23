import type { Express } from 'express';
import { appendAudit, loadDb, saveDb } from '../db.ts';
import { getMetaOverview, sendMetaConversionsEvent, sendWhatsAppCloudMessage } from '../meta.ts';
import type { RouteContext } from './context.ts';

/**
 * Meta Business portfolio, Conversions API and WhatsApp Cloud API proxy
 * routes. Handlers extracted verbatim from the former createApp() in server.ts.
 */
export function registerMetaRoutes(app: Express, ctx: RouteContext): void {
  app.get('/api/meta/overview', async (_req, res) => {
    try {
      const eco = await ctx.fetchEcosystemCached(false);
      const overview = await getMetaOverview(eco.whatsapp);
      return res.json(overview);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Meta Graph overview failed.' });
    }
  });

  app.post('/api/meta/sync', async (_req, res) => {
    try {
      const eco = await ctx.fetchEcosystemCached(true);
      const overview = await getMetaOverview(eco.whatsapp);
      const dbState = await loadDb();
      appendAudit(
        dbState,
        'Meta Graph API',
        overview.graphStatus === 'verified'
          ? `Verified System User ${overview.systemUser.id}: ${overview.verifiedPages.length} Pages, ${overview.verifiedWabas.length} WABAs, ${overview.verifiedCatalogs.length} Catalogs`
          : `Meta sync probe (${overview.graphStatus}): ${overview.graphError?.message || 'Pending configuration'}`,
        overview.graphStatus === 'verified' ? 'info' : 'warning',
      );
      await saveDb(dbState);
      return res.json({ overview, state: ctx.mergeIntoState(await loadDb(), eco) });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Meta Graph sync failed.' });
    }
  });

  app.post('/api/meta/capi/event', async (req, res) => {
    try {
      const eco = await ctx.fetchEcosystemCached(false);
      const body = req.body ?? {};
      const result = await sendMetaConversionsEvent(
        {
          datasetId: typeof body.datasetId === 'string' ? body.datasetId : undefined,
          eventName: String(body.eventName || 'Lead'),
          value: body.value !== undefined ? Number(body.value) : undefined,
          currency: typeof body.currency === 'string' ? body.currency : 'USD',
          email: typeof body.email === 'string' ? body.email : undefined,
          phone: typeof body.phone === 'string' ? body.phone : undefined,
          externalId: typeof body.externalId === 'string' ? body.externalId : undefined,
          eventSourceUrl: typeof body.eventSourceUrl === 'string' ? body.eventSourceUrl : undefined,
          actionSource: typeof body.actionSource === 'string' ? body.actionSource : 'website',
          testEventCode: typeof body.testEventCode === 'string' ? body.testEventCode : undefined,
        },
        eco.whatsapp,
      );
      const dbState = await loadDb();
      appendAudit(
        dbState,
        'Meta Conversions API',
        result.ok
          ? `Dispatched ${result.eventName} (${result.eventId}) to Dataset ${result.datasetId} (received: ${result.eventsReceived})`
          : `CAPI dispatch blocked for ${result.datasetId}: ${result.error?.message || 'Unknown error'}`,
        result.ok ? 'info' : 'warning',
      );
      await saveDb(dbState);
      return res.status(result.ok ? 200 : 502).json(result);
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || 'Conversions API dispatch failed.' });
    }
  });

  app.post('/api/meta/whatsapp/send', async (req, res) => {
    try {
      const eco = await ctx.fetchEcosystemCached(false);
      const body = req.body ?? {};
      const result = await sendWhatsAppCloudMessage(
        {
          phoneNumberId: typeof body.phoneNumberId === 'string' ? body.phoneNumberId : undefined,
          to: String(body.to || ''),
          mode: body.mode === 'template' ? 'template' : 'text',
          body: typeof body.body === 'string' ? body.body : undefined,
          templateName: typeof body.templateName === 'string' ? body.templateName : undefined,
          languageCode: typeof body.languageCode === 'string' ? body.languageCode : undefined,
        },
        eco.whatsapp,
      );
      const dbState = await loadDb();
      appendAudit(
        dbState,
        'WhatsApp Cloud API',
        result.ok
          ? `Sent WhatsApp ${body.mode === 'template' ? 'template' : 'message'} to +${result.to} (${result.messageId || 'accepted'})`
          : `WhatsApp Cloud send failed for +${result.to}: ${result.error?.message || 'Unknown error'}`,
        result.ok ? 'info' : 'warning',
      );
      await saveDb(dbState);
      return res.status(result.ok ? 200 : 502).json(result);
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || 'WhatsApp Cloud API send failed.' });
    }
  });
}

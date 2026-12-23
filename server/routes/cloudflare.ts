import type { Express } from 'express';
import { appendAudit, loadDb, saveDb } from '../db.ts';
import {
  createCloudflareDnsRecord,
  createR2Bucket,
  deleteCloudflareDnsRecord,
  ensureCloudflareZone,
  getCloudflareOverview,
  listR2Objects,
  purgeCloudflareCache,
  putR2Object,
} from '../cloudflare.ts';
import type { RouteContext } from './context.ts';

/**
 * Server-side Cloudflare zone, DNS, R2 and ecosystem proxy routes.
 * Handlers extracted verbatim from the former createApp() in server.ts.
 */
export function registerCloudflareRoutes(app: Express, ctx: RouteContext): void {
  app.get('/api/cloudflare/overview', async (req, res) => {
    try {
      const domain = typeof req.query['domain'] === 'string' ? req.query['domain'] : undefined;
      const overview = await getCloudflareOverview(domain);
      return res.json(overview);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Cloudflare overview failed.' });
    }
  });

  app.post('/api/cloudflare/zone/ensure', async (req, res) => {
    try {
      const domain = typeof req.body?.domain === 'string' ? req.body.domain : 'playbeat.digital';
      const zone = await ensureCloudflareZone(domain);
      const dbState = await loadDb();
      appendAudit(dbState, 'Cloudflare Edge', `Connected & verified zone ${zone.name} (${zone.id})`);
      await saveDb(dbState);
      const overview = await getCloudflareOverview(zone.name);
      return res.json({ zone, overview });
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || 'Failed to add Cloudflare zone.' });
    }
  });

  app.post('/api/cloudflare/dns', async (req, res) => {
    try {
      const { zoneId, type, name, content, proxied, ttl } = req.body ?? {};
      const record = await createCloudflareDnsRecord(String(zoneId || ''), {
        type: String(type || 'A'),
        name: String(name || ''),
        content: String(content || ''),
        proxied: Boolean(proxied),
        ttl: Number(ttl) || 1,
      });
      const dbState = await loadDb();
      appendAudit(
        dbState,
        'Cloudflare DNS',
        `Created ${record.type} record ${record.name} -> ${record.content}`,
      );
      await saveDb(dbState);
      return res.status(201).json({ record });
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || 'Failed to create DNS record.' });
    }
  });

  app.delete('/api/cloudflare/dns/:zoneId/:recordId', async (req, res) => {
    try {
      await deleteCloudflareDnsRecord(req.params.zoneId, req.params.recordId);
      const dbState = await loadDb();
      appendAudit(
        dbState,
        'Cloudflare DNS',
        `Deleted DNS record ${req.params.recordId} on zone ${req.params.zoneId}`,
        'warning',
      );
      await saveDb(dbState);
      return res.json({ ok: true });
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || 'Failed to delete DNS record.' });
    }
  });

  app.post('/api/cloudflare/cache/purge', async (req, res) => {
    try {
      const zoneId = String(req.body?.zoneId || '');
      await purgeCloudflareCache(zoneId);
      const dbState = await loadDb();
      appendAudit(dbState, 'Cloudflare Edge', `Purged global edge cache for zone ${zoneId}`);
      await saveDb(dbState);
      return res.json({ ok: true });
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || 'Failed to purge cache.' });
    }
  });

  app.post('/api/cloudflare/r2/buckets', async (req, res) => {
    try {
      const name = String(req.body?.name || '');
      await createR2Bucket(name);
      const dbState = await loadDb();
      appendAudit(dbState, 'Cloudflare R2', `Provisioned R2 bucket "${name.trim().toLowerCase()}"`);
      await saveDb(dbState);
      return res.status(201).json({ ok: true });
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || 'Failed to create R2 bucket.' });
    }
  });

  app.get('/api/cloudflare/r2/objects', async (req, res) => {
    try {
      const bucket = String(
        req.query['bucket'] || process.env['CLOUDFLARE_R2_BUCKET'] || 'playbeat-digital-assets',
      );
      const objects = await listR2Objects(bucket);
      return res.json({ bucket, objects });
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || 'Failed to list R2 objects.' });
    }
  });

  app.post('/api/cloudflare/r2/snapshot', async (req, res) => {
    try {
      const bucket = String(
        req.body?.bucket || process.env['CLOUDFLARE_R2_BUCKET'] || 'playbeat-digital-assets',
      );
      const dbState = await loadDb();
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const key = `snapshots/playbeat-ecosystem-${stamp}.json`;
      await putR2Object(bucket, key, JSON.stringify(dbState, null, 2), 'application/json');
      appendAudit(dbState, 'Cloudflare R2', `Backed up ecosystem snapshot to r2://${bucket}/${key}`);
      await saveDb(dbState);
      return res.status(201).json({ ok: true, key, bucket });
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || 'Failed to upload snapshot to R2.' });
    }
  });

  // Cloudflare CRM, WhatsApp & Wallets Ecosystem Routes
  app.get('/api/cloudflare/ecosystem', async (_req, res) => {
    try {
      const ecosystem = await ctx.fetchEcosystemCached(false);
      return res.json(ecosystem);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Cloudflare ecosystem sync failed.' });
    }
  });

  app.post('/api/cloudflare/sync', async (_req, res) => {
    try {
      const ecosystem = await ctx.fetchEcosystemCached(true);
      const base = await loadDb();
      if (ecosystem.configured) {
        appendAudit(
          base,
          'Cloudflare Sync',
          `Synced ${ecosystem.crm.leads.length} CRM leads, ${ecosystem.wallets.rails.length} wallet rails, ${ecosystem.zones.length} zones`,
        );
        await saveDb(base);
      }
      return res.json({
        ecosystem,
        state: ctx.mergeIntoState(base, ecosystem),
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Cloudflare force sync failed.' });
    }
  });
}

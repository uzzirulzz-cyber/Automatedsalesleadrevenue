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
import { validate } from '../validation.ts';
import {
  cloudflareBucketBody,
  cloudflareBucketQuery,
  cloudflareDnsParams,
  cloudflareDnsRecordBody,
  cloudflareDomainQuery,
  cloudflareZoneBody,
  cloudflareZoneIdBody,
} from '../schemas/cloudflare.ts';
import type { RouteContext } from './context.ts';

/**
 * Server-side Cloudflare zone, DNS, R2 and ecosystem proxy routes.
 * Handlers extracted verbatim from the former createApp() in server.ts.
 */
export function registerCloudflareRoutes(app: Express, ctx: RouteContext): void {
  app.get(
    '/api/cloudflare/overview',
    validate('query', cloudflareDomainQuery),
    async (req, res) => {
      try {
        const { domain } = req.validated!.query as { domain?: string };
        const overview = await getCloudflareOverview(domain);
        return res.json(overview);
      } catch (err: any) {
        return res.status(500).json({ error: err?.message || 'Cloudflare overview failed.' });
      }
    },
  );

  app.post(
    '/api/cloudflare/zone/ensure',
    validate('body', cloudflareZoneBody),
    async (req, res) => {
      try {
        const { domain } = req.validated!.body as { domain?: string };
        const zone = await ensureCloudflareZone(domain ?? 'playbeat.digital');
        const dbState = await loadDb();
        appendAudit(dbState, 'Cloudflare Edge', `Connected & verified zone ${zone.name} (${zone.id})`);
        await saveDb(dbState);
        const overview = await getCloudflareOverview(zone.name);
        return res.json({ zone, overview });
      } catch (err: any) {
        return res.status(400).json({ error: err?.message || 'Failed to add Cloudflare zone.' });
      }
    },
  );

  app.post(
    '/api/cloudflare/dns',
    validate('body', cloudflareDnsRecordBody),
    async (req, res) => {
      try {
        const { zoneId, type, name, content, proxied, ttl } = req.validated!.body as {
          zoneId: string;
          type: string;
          name: string;
          content: string;
          proxied?: boolean;
          ttl?: number;
        };
        const record = await createCloudflareDnsRecord(zoneId, {
          type: type as 'A' | 'AAAA' | 'CNAME' | 'TXT' | 'MX' | 'NS' | 'SRV',
          name,
          content,
          proxied: proxied ?? false,
          ttl: ttl ?? 1,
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
    },
  );

  app.delete(
    '/api/cloudflare/dns/:zoneId/:recordId',
    validate('params', cloudflareDnsParams),
    async (req, res) => {
      try {
        const { zoneId, recordId } = req.validated!.params as { zoneId: string; recordId: string };
        await deleteCloudflareDnsRecord(zoneId, recordId);
        const dbState = await loadDb();
        appendAudit(
          dbState,
          'Cloudflare DNS',
          `Deleted DNS record ${recordId} on zone ${zoneId}`,
          'warning',
        );
        await saveDb(dbState);
        return res.json({ ok: true });
      } catch (err: any) {
        return res.status(400).json({ error: err?.message || 'Failed to delete DNS record.' });
      }
    },
  );

  app.post(
    '/api/cloudflare/cache/purge',
    validate('body', cloudflareZoneIdBody),
    async (req, res) => {
      try {
        const { zoneId } = req.validated!.body as { zoneId: string };
        await purgeCloudflareCache(zoneId);
        const dbState = await loadDb();
        appendAudit(dbState, 'Cloudflare Edge', `Purged global edge cache for zone ${zoneId}`);
        await saveDb(dbState);
        return res.json({ ok: true });
      } catch (err: any) {
        return res.status(400).json({ error: err?.message || 'Failed to purge cache.' });
      }
    },
  );

  app.post(
    '/api/cloudflare/r2/buckets',
    validate('body', cloudflareBucketBody),
    async (req, res) => {
      try {
        const { name } = req.validated!.body as { name: string };
        await createR2Bucket(name);
        const dbState = await loadDb();
        appendAudit(dbState, 'Cloudflare R2', `Provisioned R2 bucket "${name.trim().toLowerCase()}"`);
        await saveDb(dbState);
        return res.status(201).json({ ok: true });
      } catch (err: any) {
        return res.status(400).json({ error: err?.message || 'Failed to create R2 bucket.' });
      }
    },
  );

  app.get(
    '/api/cloudflare/r2/objects',
    validate('query', cloudflareBucketQuery),
    async (req, res) => {
      try {
        const { bucket } = req.validated!.query as { bucket?: string };
        const bucketName = bucket ?? process.env['CLOUDFLARE_R2_BUCKET'] ?? 'playbeat-digital-assets';
        const objects = await listR2Objects(bucketName);
        return res.json({ bucket: bucketName, objects });
      } catch (err: any) {
        return res.status(400).json({ error: err?.message || 'Failed to list R2 objects.' });
      }
    },
  );

  app.post(
    '/api/cloudflare/r2/snapshot',
    validate('body', cloudflareBucketBody),
    async (req, res) => {
      try {
        const { name: bucket } = req.validated!.body as { name: string };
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
    },
  );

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

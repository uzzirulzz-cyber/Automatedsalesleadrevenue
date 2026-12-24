import request from 'supertest';
import type { Express } from 'express';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getExpressApp } from '../../server.ts';
import { ACCT, CF_TOKEN, R2_HOST, RECORD_ID, ZONE_ID, installFetch, masterFetch } from './helpersA.ts';

describe('Cloudflare route module (server/routes/cloudflare.ts)', () => {
  let app: Express;

  beforeAll(async () => {
    app = await getExpressApp();
  }, 30_000);

  beforeEach(() => {
    installFetch(masterFetch);
    vi.stubEnv('CLOUDFLARE_API_TOKEN', CF_TOKEN);
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', ACCT);
    vi.stubEnv('CLOUDFLARE_R2_ACCESS_KEY_ID', 'r2-route-key-id');
    vi.stubEnv('CLOUDFLARE_R2_SECRET_ACCESS_KEY', 'r2-route-secret');
    vi.stubEnv('CLOUDFLARE_R2_ENDPOINT', `https://${R2_HOST}`);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('GET /api/cloudflare/overview maps the configured provider into the 200 overview shape', async () => {
    const response = await request(app).get('/api/cloudflare/overview?domain=playbeat.digital');

    expect(response.status).toBe(200);
    expect(response.body.apiConfigured).toBe(true);
    expect(response.body.r2Configured).toBe(true);
    expect(response.body.tokenVerified).toBe(true);
    expect(response.body.accountIdMasked).toContain('••••');
    expect(response.body.domain).toBe('playbeat.digital');
    expect(response.body.zone).toEqual({
      id: ZONE_ID,
      name: 'playbeat.digital',
      status: 'active',
      nameServers: ['dane.ns.cloudflare.com', 'uma.ns.cloudflare.com'],
      planName: 'Cloudflare Pro',
      paused: false,
    });
    expect(response.body.dnsRecords).toEqual([
      {
        id: RECORD_ID,
        type: 'A',
        name: 'api.playbeat.digital',
        content: '203.0.113.10',
        proxied: true,
        ttl: 1,
      },
    ]);
    expect(response.body.sslMode).toBe('strict');
    expect(response.body.r2Buckets).toEqual([
      { name: 'playbeat-digital-assets', creationDate: '2025-05-01T00:00:00Z' },
    ]);
    expect(response.body.r2Objects).toEqual([
      { key: 'assets/logo.png', size: 1024, lastModified: '2025-06-01T00:00:00Z' },
      { key: 'snapshots/older.json', size: 2048, lastModified: '2025-06-02T00:00:00Z' },
    ]);
  }, 10_000);

  it('GET /api/cloudflare/overview degrades to the unconfigured shape without credentials', async () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', '');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '');

    const response = await request(app).get('/api/cloudflare/overview');

    expect(response.status).toBe(200);
    expect(response.body.apiConfigured).toBe(false);
    expect(response.body.tokenVerified).toBe(false);
    expect(response.body.accountIdMasked).toBe('Not configured');
    expect(response.body.zone).toBeNull();
    expect(response.body.dnsRecords).toEqual([]);
    expect(response.body.sslMode).toBe('full');
  }, 10_000);

  it('POST /api/cloudflare/zone/ensure returns zone + overview on success', async () => {
    const response = await request(app).post('/api/cloudflare/zone/ensure').send({});

    expect(response.status).toBe(200);
    expect(response.body.zone).toEqual({
      id: ZONE_ID,
      name: 'playbeat.digital',
      status: 'active',
      nameServers: ['dane.ns.cloudflare.com', 'uma.ns.cloudflare.com'],
      planName: 'Cloudflare Pro',
      paused: false,
    });
    expect(response.body.overview.zone.name).toBe('playbeat.digital');
    expect(response.body.overview.tokenVerified).toBe(true);
  }, 10_000);

  it('POST /api/cloudflare/zone/ensure maps missing credentials to 400', async () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', '');

    const response = await request(app)
      .post('/api/cloudflare/zone/ensure')
      .send({ domain: 'playbeat.digital' });

    expect(response.status).toBe(400);
    expect(response.body.error).toBe(
      'CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID must be configured in Settings > Secrets.',
    );
  }, 10_000);

  it('POST /api/cloudflare/dns creates a record (201) and rejects unsupported types (400)', async () => {
    const created = await request(app).post('/api/cloudflare/dns').send({
      zoneId: ZONE_ID,
      type: 'A',
      name: 'api.playbeat.digital',
      content: '203.0.113.10',
      proxied: true,
      ttl: 1,
    });

    expect(created.status).toBe(201);
    expect(created.body.record).toEqual({
      id: RECORD_ID,
      type: 'A',
      name: 'api.playbeat.digital',
      content: '203.0.113.10',
      proxied: true,
      ttl: 1,
    });

    const rejected = await request(app)
      .post('/api/cloudflare/dns')
      .send({ zoneId: ZONE_ID, type: 'FAKE', name: 'x.playbeat.digital', content: '1.2.3.4' });

    expect(rejected.status).toBe(400);
    expect(rejected.body.error).toBe('Invalid request.');
    expect(
      rejected.body.issues.some(
        (i: { path: string; message: string }) => i.path === 'type' && i.message.includes('Invalid option'),
      ),
    ).toBe(true);
  }, 10_000);

  it('DELETE /api/cloudflare/dns/:zoneId/:recordId returns ok and 400s on bad identifiers', async () => {
    const deleted = await request(app).delete(`/api/cloudflare/dns/${ZONE_ID}/${RECORD_ID}`);
    expect(deleted.status).toBe(200);
    expect(deleted.body).toEqual({ ok: true });

    const invalid = await request(app).delete(`/api/cloudflare/dns/zz/${RECORD_ID}`);
    expect(invalid.status).toBe(400);
    expect(invalid.body.error).toBe('Invalid zone or record identifier.');
  }, 10_000);

  it('POST /api/cloudflare/cache/purge returns ok and 400s on invalid zone id', async () => {
    const purged = await request(app).post('/api/cloudflare/cache/purge').send({ zoneId: ZONE_ID });
    expect(purged.status).toBe(200);
    expect(purged.body).toEqual({ ok: true });

    const invalid = await request(app).post('/api/cloudflare/cache/purge').send({ zoneId: 'zz' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error).toBe('Invalid Cloudflare zone ID.');
  }, 10_000);

  it('POST /api/cloudflare/r2/buckets provisions a bucket (201) and rejects bad names (400)', async () => {
    const created = await request(app).post('/api/cloudflare/r2/buckets').send({ name: 'brand-new-bucket' });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({ ok: true });

    const rejected = await request(app).post('/api/cloudflare/r2/buckets').send({ name: 'ab' });
    expect(rejected.status).toBe(400);
    expect(rejected.body.error).toBe('Bucket name must be 3-63 lowercase letters, digits, or hyphens.');
  }, 10_000);

  it('GET /api/cloudflare/r2/objects lists S3 objects (200) and rejects bad buckets (400)', async () => {
    const listed = await request(app).get('/api/cloudflare/r2/objects?bucket=playbeat-digital-assets');
    expect(listed.status).toBe(200);
    expect(listed.body.bucket).toBe('playbeat-digital-assets');
    expect(listed.body.objects).toEqual([
      { key: 'assets/logo.png', size: 1024, lastModified: '2025-06-01T00:00:00Z' },
      { key: 'snapshots/older.json', size: 2048, lastModified: '2025-06-02T00:00:00Z' },
    ]);

    const rejected = await request(app).get('/api/cloudflare/r2/objects?bucket=X');
    expect(rejected.status).toBe(400);
    expect(rejected.body.error).toBe('Invalid R2 bucket name.');
  }, 10_000);

  it('POST /api/cloudflare/r2/snapshot uploads a backup (201) and 400s without R2 credentials', async () => {
    const snapshot = await request(app).post('/api/cloudflare/r2/snapshot').send({});
    expect(snapshot.status).toBe(201);
    expect(snapshot.body.ok).toBe(true);
    expect(snapshot.body.bucket).toBe('playbeat-digital-assets');
    expect(snapshot.body.key).toMatch(/^snapshots\/playbeat-ecosystem-\d{4}-\d{2}-\d{2}T.+\.json$/);

    vi.stubEnv('CLOUDFLARE_R2_ENDPOINT', '');
    vi.stubEnv('CLOUDFLARE_R2_ACCESS_KEY_ID', '');
    vi.stubEnv('CLOUDFLARE_R2_SECRET_ACCESS_KEY', '');
    const failed = await request(app).post('/api/cloudflare/r2/snapshot').send({});
    expect(failed.status).toBe(400);
    expect(failed.body.error).toBe('Cloudflare R2 S3 credentials are not configured in Settings > Secrets.');
  }, 10_000);

  it('GET /api/cloudflare/ecosystem returns the verified ecosystem snapshot shape', async () => {
    const response = await request(app).get('/api/cloudflare/ecosystem');

    expect(response.status).toBe(200);
    expect(response.body.configured).toBe(true);
    expect(typeof response.body.verifiedAt).toBe('string');
    expect(response.body.zones).toEqual([
      {
        id: ZONE_ID,
        name: 'playbeat.digital',
        status: 'active',
        nameServers: ['dane.ns.cloudflare.com', 'uma.ns.cloudflare.com'],
        planName: 'Cloudflare Pro',
        paused: false,
      },
    ]);
    expect(response.body.d1Databases.map((d: any) => d.name)).toEqual([
      'playbeat-sales-agent',
      'playbeat-crm',
      'playbeat-admin-db',
    ]);
    expect(response.body.workers).toEqual([{ id: 'playbeat-edge-worker', routesCount: 1 }]);
    expect(response.body.crm.leads[0].externalId).toBe('PB-L-9001');
    expect(response.body.crm.quotes[0].sku).toBe('PB-DIG-101');
    expect(response.body.crm.outreach[0].status).toBe('sent');
    expect(response.body.whatsapp.configured).toBe(true);
    expect(response.body.whatsapp.wabaId).toBe('98765432109876');
    expect(response.body.whatsapp.d1MessagesCount).toBe(5);
    expect(response.body.whatsapp.recentMetaLogs).toHaveLength(1);
    expect(response.body.wallets.rails.map((r: any) => r.id).sort()).toEqual([
      'cf-bank-settlement',
      'cf-ewallet-settlement',
      'cf-tron-trc20',
    ]);
    expect(response.body.wallets.verifiedUsdtBalance).toBe(90);
    expect(response.body.wallets.settledUsdOrders).toBe(75);
    expect(response.body.wallets.orders[0].orderId).toBe('ORD-ROUTE-1');
  }, 10_000);

  it('POST /api/cloudflare/sync persists the audit entry and returns the merged state', async () => {
    const response = await request(app).post('/api/cloudflare/sync');

    expect(response.status).toBe(200);
    expect(response.body.ecosystem.configured).toBe(true);

    const state = response.body.state;
    expect(state.audits[0].actor).toBe('Cloudflare Sync');
    expect(state.audits[0].action).toBe('Synced 1 CRM leads, 3 wallet rails, 1 zones');
    expect(
      state.leads.some((l: any) => l.externalId === 'PB-L-9001' && l.source.includes('playbeat-sales-agent')),
    ).toBe(true);
    expect(state.wallet.usd).toBe(75);
    expect(state.wallet.assets.USDT).toBe(90);
    expect(state.waCounters).toEqual({ sent: 1, delivered: 5, replies: 2 });
    expect(state.txs.some((t: any) => t.id === 'ORD-ROUTE-1')).toBe(true);
    expect(state.devices.map((d: any) => d.id)).toEqual([
      'CF-ZONE-1',
      'CF-D1-1',
      'CF-D1-2',
      'CF-D1-3',
      'CF-WRK-1',
    ]);
  }, 10_000);
});

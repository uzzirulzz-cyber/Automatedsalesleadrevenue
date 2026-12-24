import request from 'supertest';
import type { Express } from 'express';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getExpressApp,
  installFetch,
  masterFetch,
  DATASET_ID,
  GRAPH_SYSTEM_USER,
  WABA_ID,
  WA_PHONE_ID,
} from './helpersB.ts';

describe('Meta route module (server/routes/meta.ts)', () => {
  let app: Express;

  beforeAll(async () => {
    app = await getExpressApp();
  }, 30_000);

  beforeEach(() => {
    installFetch(masterFetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('GET /api/meta/overview returns the unconfigured shape without META_ACCESS_TOKEN', async () => {
    const response = await request(app).get('/api/meta/overview');

    expect(response.status).toBe(200);
    expect(response.body.tokenConfigured).toBe(false);
    expect(response.body.tokenHashPrefix).toBeNull();
    expect(response.body.graphStatus).toBe('unconfigured');
    expect(response.body.graphError).toBeNull();
    expect(response.body.systemUser).toMatchObject({
      id: '61594692800841',
      name: 'Admin',
      verifiedLive: false,
    });
    expect(response.body.configuredIds.source).toBe('Pending Server Env / KV IDs');
    expect(response.body.declaredPortfolioAssets.length).toBeGreaterThan(10);
    expect(response.body.verifiedPages).toEqual([]);
  }, 10_000);

  it('GET /api/meta/overview verifies the stubbed Graph portfolio', async () => {
    vi.stubEnv('META_ACCESS_TOKEN', 'meta-route-token');
    vi.stubEnv('META_WABA_ID', WABA_ID);
    vi.stubEnv('META_WA_PHONE_NUMBER_ID', WA_PHONE_ID);
    vi.stubEnv('META_DATASET_ID', DATASET_ID);

    const response = await request(app).get('/api/meta/overview');

    expect(response.status).toBe(200);
    expect(response.body.tokenConfigured).toBe(true);
    expect(response.body.tokenHashPrefix).toMatch(/^sha256:[0-9a-f]{12}…$/);
    expect(response.body.graphStatus).toBe('verified');
    expect(response.body.systemUser).toMatchObject({
      id: GRAPH_SYSTEM_USER,
      verifiedLive: true,
      liveName: 'PlayBeat System User',
    });
    expect(response.body.verifiedPages[0]).toMatchObject({
      id: '112233445566',
      name: 'Playbeat Digital',
      fanCount: 1200,
    });
    expect(response.body.verifiedPages[0].instagramAccount).toMatchObject({
      username: 'playbeatdigital0',
      followersCount: 540,
    });
    expect(response.body.verifiedWabas).toHaveLength(1);
    expect(response.body.verifiedWabas[0].phoneNumbers[0]).toMatchObject({
      id: WA_PHONE_ID,
      qualityRating: 'GREEN',
    });
    expect(response.body.verifiedCatalogs).toEqual([
      { id: '445566778899', name: 'WhatsApp Product Catalog (#1)', productCount: 3 },
    ]);
    expect(response.body.verifiedDataset).toMatchObject({
      id: DATASET_ID,
      name: 'WhatsApp Marketing Message Event Sharing',
    });
    expect(response.body.configuredIds.wabaId).toBe(WABA_ID);
    expect(
      response.body.declaredPortfolioAssets.some((a: any) => a.verificationStatus === 'verified_live'),
    ).toBe(true);
  }, 10_000);

  it('POST /api/meta/sync persists the verified-system-user audit entry', async () => {
    vi.stubEnv('META_ACCESS_TOKEN', 'meta-route-token');

    const response = await request(app).post('/api/meta/sync');

    expect(response.status).toBe(200);
    expect(response.body.overview.graphStatus).toBe('verified');
    expect(response.body.state.audits[0].actor).toBe('Meta Graph API');
    expect(response.body.state.audits[0].action).toContain(`Verified System User ${GRAPH_SYSTEM_USER}`);
    expect(response.body.state.audits[0].severity).toBe('info');
  }, 10_000);

  it('POST /api/meta/capi/event dispatches to the stubbed Graph (200) and maps blocked dispatches to 502', async () => {
    vi.stubEnv('META_ACCESS_TOKEN', 'meta-route-token');

    const dispatched = await request(app).post('/api/meta/capi/event').send({
      datasetId: DATASET_ID,
      eventName: 'Lead',
      value: 49.99,
      email: 'buyer@example.org',
      externalId: 'lead-5',
      eventSourceUrl: 'https://playbeat.digital/pricing',
      actionSource: 'website',
    });

    expect(dispatched.status).toBe(200);
    expect(dispatched.body.ok).toBe(true);
    expect(dispatched.body.datasetId).toBe(DATASET_ID);
    expect(dispatched.body.eventName).toBe('Lead');
    expect(dispatched.body.eventId).toMatch(/^pb-capi-/);
    expect(dispatched.body.eventsReceived).toBe(1);
    expect(dispatched.body.fbtraceId).toBe('TRACE-ROUTE-1');

    installFetch(masterFetch, (url) =>
      url.endsWith('/events')
        ? {
            body: {
              error: { message: 'Request was blocked by data policy', type: 'GraphException', code: 200 },
            },
          }
        : undefined,
    );
    const blocked = await request(app)
      .post('/api/meta/capi/event')
      .send({ datasetId: DATASET_ID, eventName: 'Lead' });

    expect(blocked.status).toBe(502);
    expect(blocked.body.ok).toBe(false);
    expect(blocked.body.eventsReceived).toBe(0);
    expect(blocked.body.error).toMatchObject({ message: 'Request was blocked by data policy', code: 200 });
  }, 10_000);

  it('POST /api/meta/whatsapp/send maps send success (200), Graph failure (502) and 400 without token', async () => {
    vi.stubEnv('META_ACCESS_TOKEN', 'meta-route-token');

    const sent = await request(app).post('/api/meta/whatsapp/send').send({
      phoneNumberId: WA_PHONE_ID,
      to: '447700900123',
      body: 'Route layer WhatsApp test',
    });

    expect(sent.status).toBe(200);
    expect(sent.body).toMatchObject({
      ok: true,
      phoneNumberId: WA_PHONE_ID,
      to: '447700900123',
      messageId: 'wamid.ROUTE1',
      waId: '447700900123',
    });

    installFetch(masterFetch, (url) =>
      url.endsWith('/messages')
        ? { body: { error: { message: 'recipient phone number is not on the WABA', code: 131030 } } }
        : undefined,
    );
    const failed = await request(app).post('/api/meta/whatsapp/send').send({
      phoneNumberId: WA_PHONE_ID,
      to: '447700900123',
      body: 'This will be rejected',
    });

    expect(failed.status).toBe(502);
    expect(failed.body.ok).toBe(false);
    expect(failed.body.error).toMatchObject({
      message: 'recipient phone number is not on the WABA',
      code: 131030,
    });

    vi.stubEnv('META_ACCESS_TOKEN', '');
    const unconfigured = await request(app).post('/api/meta/whatsapp/send').send({
      phoneNumberId: WA_PHONE_ID,
      to: '447700900123',
      body: 'No token configured',
    });
    expect(unconfigured.status).toBe(400);
    expect(unconfigured.body.error).toBe('META_ACCESS_TOKEN is not configured in Settings > Secrets.');
  }, 10_000);
});

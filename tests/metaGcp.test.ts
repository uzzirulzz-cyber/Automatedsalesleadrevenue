import { afterEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import type { CloudflareWhatsAppStatus } from '../src/types.ts';
import {
  getMetaEnvConfig,
  getMetaOverview,
  sendMetaConversionsEvent,
  sendWhatsAppCloudMessage,
} from '../server/meta.ts';
import { getGcpConfig, getGcpOverview, GCP_RESTRICTED_APIS } from '../server/gcp.ts';

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const META_TOKEN = 'unit-meta-token';

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value.trim().toLowerCase(), 'utf8').digest('hex');
}

function sha256Prefix(value: string): string {
  return `sha256:${crypto.createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 12)}…`;
}

interface Reply {
  ok?: boolean;
  status?: number;
  payload?: unknown;
  badJson?: boolean;
}

/**
 * Stubs global fetch with canned responses matched by URL substring.
 * Unmatched URLs fall back to `{ ok: true, status: 200, payload: {} }`.
 */
function stubUrlFetch(routes: Record<string, Reply>, fallback: Reply = {}) {
  const resolved = { ok: true, status: 200, payload: {}, ...fallback };
  const mock = vi.fn(async (input: any, _init?: any) => {
    const url = String(input);
    for (const key of Object.keys(routes)) {
      if (url.includes(key)) {
        const reply = routes[key]!;
        if (reply.badJson) {
          return {
            ok: reply.ok ?? true,
            status: reply.status ?? 200,
            json: async () => {
              throw new Error('invalid JSON payload');
            },
          };
        }
        return {
          ok: reply.ok ?? true,
          status: reply.status ?? 200,
          json: async () => reply.payload,
        };
      }
    }
    return { ok: resolved.ok, status: resolved.status, json: async () => resolved.payload };
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

function stubMetaEnv(overrides: Record<string, string> = {}) {
  const defaults: Record<string, string> = {
    META_ACCESS_TOKEN: '',
    META_SYSTEM_USER_ID: '',
    META_BUSINESS_ID: '',
    META_WABA_ID: '',
    META_WA_PHONE_NUMBER_ID: '',
    META_DATASET_ID: '',
    META_PIXEL_ID: '',
    META_PAGE_ID: '',
    META_IG_ACCOUNT_ID: '',
    META_CATALOG_ID: '',
  };
  for (const [key, value] of Object.entries({ ...defaults, ...overrides })) {
    vi.stubEnv(key, value);
  }
}

function makeCfWhatsApp(overrides: Partial<CloudflareWhatsAppStatus> = {}): CloudflareWhatsAppStatus {
  return {
    configured: true,
    wabaId: '',
    waPhoneNumberId: '',
    datasetId: '',
    metaAppConnected: true,
    metaAppEmail: 'ops@playbeat.digital',
    metaDatasetId: '',
    d1ConversationsCount: 3,
    d1MessagesCount: 9,
    d1PhoneNumbersCount: 1,
    d1IntegrationsCount: 1,
    recentMetaLogs: [],
    source: 'Cloudflare D1 (playbeat-crm) + KV (playbeat-digital-kv)',
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/* ------------------------------------------------------------------ */
/* getMetaEnvConfig                                                    */
/* ------------------------------------------------------------------ */

describe('getMetaEnvConfig', () => {
  it('falls back to defaults and the pending source when nothing is configured', () => {
    stubMetaEnv();
    const cfg = getMetaEnvConfig(null);
    expect(cfg).toMatchObject({
      accessToken: '',
      systemUserId: '61594692800841',
      businessId: '',
      wabaId: '',
      waPhoneNumberId: '',
      datasetId: '',
      pixelId: '',
      pageId: '',
      igAccountId: '',
      catalogId: '',
      source: 'Pending Server Env / KV IDs',
    });
  });

  it('prefers server env secrets over the Cloudflare KV slice', () => {
    stubMetaEnv({
      META_ACCESS_TOKEN: META_TOKEN,
      META_WABA_ID: '111111',
      META_DATASET_ID: '222222',
      META_WA_PHONE_NUMBER_ID: '333333',
    });
    const cfg = getMetaEnvConfig(
      makeCfWhatsApp({ wabaId: '444444', datasetId: '555555', waPhoneNumberId: '666666' }),
    );
    expect(cfg.wabaId).toBe('111111');
    expect(cfg.datasetId).toBe('222222');
    expect(cfg.waPhoneNumberId).toBe('333333');
    expect(cfg.source).toBe('Server Env Secrets + Cloudflare KV (pb:meta:config:v1)');
  });

  it('uses the KV slice and metaDatasetId fallback when env ids are empty', () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    const cfg = getMetaEnvConfig(
      makeCfWhatsApp({
        wabaId: '444444',
        waPhoneNumberId: '666666',
        datasetId: '',
        metaDatasetId: '777777',
      }),
    );
    expect(cfg.wabaId).toBe('444444');
    expect(cfg.waPhoneNumberId).toBe('666666');
    expect(cfg.datasetId).toBe('777777'); // metaDatasetId fallback
    expect(cfg.source).toBe('Cloudflare KV (pb:meta:config:v1)');
  });
});

/* ------------------------------------------------------------------ */
/* getMetaOverview                                                     */
/* ------------------------------------------------------------------ */

describe('getMetaOverview', () => {
  it('returns the exact unconfigured shape when META_ACCESS_TOKEN is unset', async () => {
    stubMetaEnv();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const overview = await getMetaOverview(makeCfWhatsApp());
    expect(overview.graphApiVersion).toBe('v23.0');
    expect(overview.graphStatus).toBe('unconfigured');
    expect(overview.tokenConfigured).toBe(false);
    expect(overview.tokenHashPrefix).toBeNull();
    expect(overview.graphError).toBeNull();
    expect(overview.systemUser).toEqual({
      id: '61594692800841',
      name: 'Admin',
      role: 'Admin access',
      verifiedLive: false,
    });
    expect(overview.configuredIds).toMatchObject({
      wabaId: '',
      waPhoneNumberId: '',
      datasetId: '',
      pixelId: '',
      pageId: '',
      igAccountId: '',
      catalogId: '',
      source: 'Pending Server Env / KV IDs',
    });
    expect(overview.permissions).toEqual([]);
    expect(overview.verifiedPages).toEqual([]);
    expect(overview.verifiedWabas).toEqual([]);
    expect(overview.verifiedApps).toEqual([]);
    expect(overview.verifiedPixels).toEqual([]);
    expect(overview.verifiedDatasets).toEqual([]);
    expect(overview.verifiedCreativeFolders).toEqual([]);
    expect(overview.verifiedLeadAccess).toBeNull();
    expect(overview.verifiedCatalogs).toEqual([]);
    expect(overview.verifiedDataset).toBeNull();
    const pageAsset = overview.declaredPortfolioAssets.find((a) => a.category === 'Facebook Page');
    expect(pageAsset).toEqual({
      category: 'Facebook Page',
      name: 'Playbeat Digital',
      accessLevel: 'Full access',
      verificationStatus: 'assigned_in_meta',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('marks the graph blocked when /me fails with code 200', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    stubUrlFetch({
      '/me?': {
        ok: false,
        status: 400,
        payload: { error: { message: 'The app user is blocked', type: 'GraphException', code: 200 } },
      },
    });

    const overview = await getMetaOverview(null);
    expect(overview.graphStatus).toBe('blocked');
    expect(overview.graphError).toEqual({
      endpoint: '/me',
      message: 'The app user is blocked',
      type: 'GraphException',
      code: 200,
      subcode: null,
    });
  });

  it('captures fbtraceId and maps subcode 5258005 to blocked', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    stubUrlFetch({
      '/me?': {
        ok: false,
        status: 403,
        payload: {
          error: {
            message: 'token expired',
            type: 'OAuthException',
            code: 190,
            error_subcode: 5258005,
            fbtrace_id: 'trace-99',
          },
        },
      },
    });

    const overview = await getMetaOverview(null);
    expect(overview.graphStatus).toBe('blocked');
    expect(overview.graphError).toMatchObject({
      endpoint: '/me',
      message: 'token expired',
      type: 'OAuthException',
      code: 190,
      subcode: 5258005,
      fbtraceId: 'trace-99',
    });
  });

  it('reports a generic error when /me fails without a blocked signature', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    stubUrlFetch({
      '/me?': {
        ok: false,
        status: 500,
        payload: { error: { message: 'something exploded', type: 'Other' } },
      },
    });

    const overview = await getMetaOverview(null);
    expect(overview.graphStatus).toBe('error');
    expect(overview.graphError).toEqual({
      endpoint: '/me',
      message: 'something exploded',
      type: 'Other',
      code: 500,
      subcode: null,
    });
  });

  it('treats an HTTP 200 response carrying a Graph error body as an error', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    stubUrlFetch({
      '/me?': { ok: true, status: 200, payload: { error: { message: 'soft failure' } } },
    });

    const overview = await getMetaOverview(null);
    expect(overview.graphStatus).toBe('blocked'); // fallback code = HTTP status 200
    expect(overview.graphError).toMatchObject({
      endpoint: '/me',
      message: 'soft failure',
      type: 'GraphException',
      code: 200,
    });
  });

  it('maps fetch rejections on /me to a NetworkError diagnostic', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('boom DNS');
      }),
    );

    const overview = await getMetaOverview(null);
    expect(overview.graphStatus).toBe('error');
    expect(overview.graphError).toEqual({
      endpoint: '/me',
      message: 'boom DNS',
      type: 'NetworkError',
      code: null,
      subcode: null,
    });
  });

  it('merges a fully successful Graph portfolio and upgrades declared assets', async () => {
    stubMetaEnv({
      META_ACCESS_TOKEN: META_TOKEN,
      META_SYSTEM_USER_ID: '61594692800841',
      META_BUSINESS_ID: '123456789012',
      META_WABA_ID: '2000000002',
      META_WA_PHONE_NUMBER_ID: '3000000001',
      META_DATASET_ID: '8000000002',
      META_PIXEL_ID: '7000000009',
      META_PAGE_ID: '4000000001',
      META_IG_ACCOUNT_ID: '4100000001',
      META_CATALOG_ID: '6000000001',
    });

    const wabaFields = 'id,name,currency';
    const fetchMock = stubUrlFetch({
      '/me?': { payload: { id: '101010101', name: 'Sys User Name' } },
      '/me/permissions': { payload: { data: [{ permission: 'business_management', status: 'granted' }] } },
      '/me/accounts': {
        payload: {
          data: [
            {
              id: '4000000001',
              name: 'Playbeat Digital',
              category: 'Media/News Company',
              fan_count: 120,
              instagram_business_account: {
                id: '4100000001',
                username: 'playbeatdigital0',
                followers_count: 5,
                media_count: 3,
              },
            },
            { id: '4000000002', name: 'Other Page' }, // no fan_count / no IG account
          ],
        },
      },
      '/me/assigned_whatsapp_business_accounts': {
        payload: {
          data: [
            {
              id: '2000000001',
              name: 'Assigned Waba',
              currency: 'PKR',
              account_review_status: 'APPROVED',
              phone_numbers: {
                data: [
                  {
                    id: '3000000002',
                    display_phone_number: '+92 300 000 0000',
                    verified_name: 'Playbeat PK',
                    quality_rating: 'GREEN',
                    code_verification_status: 'VERIFIED',
                  },
                ],
              },
            },
          ],
        },
      },
      '/2000000002?': {
        payload: {
          id: '2000000002',
          name: 'Playbeat Digital',
          currency: 'USD',
          account_review_status: 'APPROVED',
          phone_numbers: {
            data: [
              {
                id: '3000000001',
                display_phone_number: '+1 555 010 0100',
                verified_name: 'Playbeat',
                quality_rating: 'BLUE',
                code_verification_status: 'VERIFIED',
              },
            ],
          },
        },
      },
      '/me/assigned_product_catalogs': {
        payload: {
          data: [
            { id: '6000000001', name: 'WhatsApp Product Catalog', product_count: 12 },
            { id: '6000000002', name: 'WhatsApp Product Catalog', product_count: 3 },
          ],
        },
      },
      '/8000000002?': {
        payload: { id: '8000000002', name: 'Configured Dataset', last_fired_time: '2025-06-01T00:00:00Z' },
      },
      '/61594692800841?': { payload: { id: '61594692800841', name: 'Playbeat Admin' } },
      '/123456789012/owned_whatsapp_business_accounts': {
        payload: { data: [{ id: '2000000001', name: 'Owned Waba' }] }, // dedupes by id, name wins
      },
      '/123456789012/client_whatsapp_business_accounts': {
        payload: { data: [{ id: '2000000003', name: 'Client Waba', phone_numbers: { data: [] } }] },
      },
      '/101010101/assigned_applications': {
        payload: {
          data: [
            { id: '5000000001', name: 'Consumer' },
            { id: '5000000002', name: 'MyPlaybeat' },
          ],
        },
      },
      '/101010101/assigned_ads_pixels': {
        payload: { data: [{ id: '7000000001', name: 'fd', tasks: ['ANALYZE'] }] },
      },
      '/101010101/assigned_offline_conversion_data_sets': {
        payload: { data: [{ id: '8000000001', name: 'Consumer', tasks: ['EDIT'] }] },
      },
      '/101010101/assigned_creative_folders': {
        payload: { data: [{ id: '9000000001', name: 'fggg', tasks: ['READ'] }] },
      },
      '/4000000001/assigned_users': {
        payload: {
          data: [{ id: '101010101', name: 'Sys User Name', tasks: ['MANAGE_LEADS', 'MANAGE'] }],
        },
      },
    });
    void wabaFields;

    const overview = await getMetaOverview(null);

    expect(overview.graphStatus).toBe('verified');
    expect(overview.tokenConfigured).toBe(true);
    expect(overview.tokenHashPrefix).toBe(sha256Prefix(META_TOKEN));
    expect(overview.systemUser).toMatchObject({
      id: '61594692800841',
      liveId: '61594692800841',
      liveName: 'Playbeat Admin',
      verifiedLive: true,
    });
    expect(overview.configuredIds).toMatchObject({
      wabaId: '2000000002',
      waPhoneNumberId: '3000000001',
      datasetId: '8000000002',
      pixelId: '7000000009',
      pageId: '4000000001',
      igAccountId: '4100000001',
      catalogId: '6000000001',
      source: 'Server Env Secrets',
    });
    expect(overview.permissions).toEqual([{ permission: 'business_management', status: 'granted' }]);

    expect(overview.verifiedPages[0]).toMatchObject({
      id: '4000000001',
      name: 'Playbeat Digital',
      category: 'Media/News Company',
      fanCount: 120,
      instagramAccount: { id: '4100000001', username: 'playbeatdigital0', followersCount: 5, mediaCount: 3 },
    });
    expect(overview.verifiedPages[1]).toMatchObject({
      id: '4000000002',
      fanCount: undefined,
      instagramAccount: null,
    });

    // WABAs dedupe by id: assigned/owned overlap → owned name wins, plus configured + client.
    expect(overview.verifiedWabas.map((w) => [w.id, w.name])).toEqual([
      ['2000000001', 'Owned Waba'],
      ['2000000003', 'Client Waba'],
      ['2000000002', 'Playbeat Digital'],
    ]);
    expect(overview.verifiedWabas[2].phoneNumbers[0]).toMatchObject({
      id: '3000000001',
      displayPhoneNumber: '+1 555 010 0100',
      verifiedName: 'Playbeat',
      qualityRating: 'BLUE',
      codeVerificationStatus: 'VERIFIED',
    });
    expect(overview.verifiedWabas[1].phoneNumbers).toEqual([]);

    expect(overview.verifiedApps).toEqual([
      { id: '5000000001', name: 'Consumer' },
      { id: '5000000002', name: 'MyPlaybeat' },
    ]);
    expect(overview.verifiedPixels).toEqual([{ id: '7000000001', name: 'fd', tasks: ['ANALYZE'] }]);
    expect(overview.verifiedCreativeFolders).toEqual([{ id: '9000000001', name: 'fggg', tasks: ['READ'] }]);
    expect(overview.verifiedCatalogs[0]).toEqual({
      id: '6000000001',
      name: 'WhatsApp Product Catalog',
      productCount: 12,
    });
    expect(overview.verifiedCatalogs[1]).toEqual({
      id: '6000000002',
      name: 'WhatsApp Product Catalog',
      productCount: 3,
    });

    // Datasets merge assigned datasets with the configured dataset (by id).
    expect(overview.verifiedDatasets).toEqual([
      { id: '8000000001', name: 'Consumer' },
      { id: '8000000002', name: 'Configured Dataset', lastFiredTime: '2025-06-01T00:00:00Z' },
    ]);
    expect(overview.verifiedDataset).toEqual({
      id: '8000000002',
      name: 'Configured Dataset',
      lastFiredTime: '2025-06-01T00:00:00Z',
    });
    expect(overview.verifiedLeadAccess).toEqual({
      pageId: '4000000001',
      systemUserId: '101010101',
      tasks: ['MANAGE_LEADS', 'MANAGE'],
    });

    const asset = (category: string, name: string) =>
      overview.declaredPortfolioAssets.find((a) => a.category === category && a.name === name)!;
    expect(asset('Facebook Page', 'Playbeat Digital')).toMatchObject({
      verificationStatus: 'verified_live',
      verifiedId: '4000000001',
    });
    expect(asset('Instagram Account', 'playbeatdigital0')).toMatchObject({
      verificationStatus: 'verified_live',
      verifiedId: '4100000001',
    });
    expect(asset('App', 'Consumer')).toMatchObject({
      verificationStatus: 'verified_live',
      verifiedId: '5000000001',
    });
    expect(asset('Lead Access', 'Playbeat Digital')).toMatchObject({
      verificationStatus: 'verified_live',
      verifiedId: '4000000001',
    });
    expect(asset('WhatsApp Account', 'Playbeat Digital')).toMatchObject({
      verificationStatus: 'verified_live',
      verifiedId: '2000000002',
    });
    expect(asset('Catalog', 'WhatsApp Product Catalog (#1)')).toMatchObject({
      verificationStatus: 'verified_live',
      verifiedId: '6000000001',
    });
    expect(asset('Catalog', 'WhatsApp Product Catalog (#2)')).toMatchObject({
      verificationStatus: 'verified_live',
      verifiedId: '6000000002',
    });
    expect(asset('Pixel', 'fd')).toMatchObject({
      verificationStatus: 'verified_live',
      verifiedId: '7000000001',
    });
    expect(asset('Dataset', 'Consumer')).toMatchObject({
      verificationStatus: 'verified_live',
      verifiedId: '8000000001',
    });
    expect(asset('Creative Folder', 'fggg')).toMatchObject({
      verificationStatus: 'verified_live',
      verifiedId: '9000000001',
    });
    // Messaging Account has no live-verification branch → stays assigned_in_meta.
    expect(asset('Messaging Account', 'Playbeat Digital').verificationStatus).toBe('assigned_in_meta');

    // Every Graph call carries the Bearer token.
    expect(fetchMock.mock.calls.length).toBeGreaterThan(0);
    for (const [, init] of fetchMock.mock.calls) {
      expect((init as any).headers.Authorization).toBe(`Bearer ${META_TOKEN}`);
    }
  });

  it('auto-populates wabaId and phone number id from verified WABAs (KV slice, no env ids)', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    stubUrlFetch({
      '/me?': { payload: { id: '101010101', name: 'KV Sys User' } },
      '/me/permissions': { ok: false, status: 400, payload: { error: { message: 'perm denied' } } },
      '/me/accounts': { payload: { data: [] } },
      '/me/assigned_whatsapp_business_accounts': {
        payload: {
          data: [
            {
              id: '2000000010',
              name: 'KV Waba',
              phone_numbers: {
                data: [
                  { id: '3000000010', display_phone_number: '+92 300 000 0010', verified_name: 'KV Phone' },
                ],
              },
            },
          ],
        },
      },
      '/me/assigned_product_catalogs': { payload: { data: [] } },
      '/8000000003?': { payload: { id: '8000000003', name: 'KV Dataset' } },
    });

    const overview = await getMetaOverview(makeCfWhatsApp({ datasetId: '8000000003' }));
    expect(overview.graphStatus).toBe('verified');
    expect(overview.configuredIds.source).toBe('Cloudflare KV (pb:meta:config:v1)');
    expect(overview.configuredIds.wabaId).toBe('2000000010'); // auto-populated
    expect(overview.configuredIds.waPhoneNumberId).toBe('3000000010'); // auto-populated
    expect(overview.configuredIds.datasetId).toBe('8000000003');
    expect(overview.permissions).toEqual([]); // permissions fetch failed → stays empty
    expect(overview.verifiedPages).toEqual([]);
    expect(overview.verifiedWabas[0].phoneNumbers[0]).toMatchObject({ verifiedName: 'KV Phone' });
    expect(overview.verifiedCatalogs).toEqual([]);
    expect(overview.verifiedDataset).toEqual({ id: '8000000003', name: 'KV Dataset' });
    expect(overview.verifiedLeadAccess).toBeNull();
  });

  it('keeps configured ids untouched and the portfolio assigned when Graph returns sparse data', async () => {
    stubMetaEnv({
      META_ACCESS_TOKEN: META_TOKEN,
      META_SYSTEM_USER_ID: '61594692800841',
      META_WABA_ID: '2000000002',
      META_DATASET_ID: '8000000002',
    });
    stubUrlFetch({
      '/me?': { payload: { id: '101010101', name: 'Sys User Name' } },
      '/61594692800841?': { payload: { id: 'not-the-same-id', name: 'Someone Else' } }, // id mismatch
    });

    const overview = await getMetaOverview(null);
    expect(overview.graphStatus).toBe('verified');
    expect(overview.systemUser.verifiedLive).toBe(false);
    expect(overview.systemUser.liveId).toBe('101010101'); // from /me
    expect(overview.systemUser.liveName).toBe('Sys User Name');
    expect(overview.verifiedWabas).toEqual([]); // no auto-population branch taken
    expect(overview.configuredIds.wabaId).toBe('2000000002');
    expect(overview.configuredIds.waPhoneNumberId).toBe('');
    expect(overview.verifiedDataset).toBeNull();
    expect(
      overview.declaredPortfolioAssets.filter((a) => a.verificationStatus === 'assigned_in_meta'),
    ).toHaveLength(overview.declaredPortfolioAssets.length);
  });
});

/* ------------------------------------------------------------------ */
/* sendMetaConversionsEvent                                            */
/* ------------------------------------------------------------------ */

describe('sendMetaConversionsEvent', () => {
  it('throws when META_ACCESS_TOKEN is not configured', async () => {
    stubMetaEnv();
    await expect(
      sendMetaConversionsEvent({ datasetId: '8000000099', eventName: 'Purchase' }),
    ).rejects.toThrow('META_ACCESS_TOKEN is not configured in Settings > Secrets.');
  });

  it('rejects unsafe dataset ids, event names and currencies', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    await expect(sendMetaConversionsEvent({ datasetId: 'abc', eventName: 'Purchase' })).rejects.toThrow(
      'Valid numeric Meta Dataset / Pixel ID is required',
    );
    await expect(
      sendMetaConversionsEvent({ datasetId: '8000000099', eventName: 'Subscribe' }),
    ).rejects.toThrow('Unsupported Conversions API event name "Subscribe".');
    await expect(
      sendMetaConversionsEvent({ datasetId: '8000000099', eventName: 'Purchase', currency: 'USDD' }),
    ).rejects.toThrow('Currency must be a valid 3-letter ISO code');
  });

  it('hashes user_data with sha256(trim+lowercase) and sends a normalized CAPI payload', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    const fetchMock = stubUrlFetch({
      '/8000000099/events': {
        payload: { events_received: 2, fbtrace_id: 'trace-9' },
      },
    });

    const result = await sendMetaConversionsEvent({
      datasetId: '8000000099',
      eventName: 'Purchase',
      value: 25.5,
      currency: 'pkr', // lower-case input → upper-cased
      email: '  Buyer@Example.COM  ',
      phone: '+92 (300) 123-4567',
      externalId: ' Ext-001 ',
      eventSourceUrl: 'http://insecure.example/landing', // not https → default
      actionSource: 'not-a-real-source', // not allowed → website fallback
      testEventCode: `  ${'T'.repeat(45)}  `, // trimmed, sliced to 40
    });

    expect(result.ok).toBe(true);
    expect(result.datasetId).toBe('8000000099');
    expect(result.eventName).toBe('Purchase');
    expect(result.eventsReceived).toBe(2);
    expect(result.fbtraceId).toBe('trace-9');
    expect(result.eventId).toMatch(/^pb-capi-[a-z0-9]+-[a-f0-9]{6}$/);

    const init = fetchMock.mock.calls.find(([u]) => String(u).includes('/8000000099/events'))![1] as any;
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe(`Bearer ${META_TOKEN}`);
    expect(init.headers['Content-Type']).toBe('application/json');

    const body = JSON.parse(init.body);
    expect(body.test_event_code).toBe('T'.repeat(40));
    const [event] = body.data;
    expect(event.event_name).toBe('Purchase');
    expect(event.action_source).toBe('website');
    expect(event.event_source_url).toBe('https://playbeat.digital');
    expect(event.event_id).toBe(result.eventId);
    expect(event.user_data).toEqual({
      em: [sha256Hex('buyer@example.com')], // trim + lowercase before hashing
      ph: [sha256Hex('923001234567')], // digits only before hashing
      external_id: [sha256Hex('ext-001')],
    });
    expect(event.custom_data).toEqual({ currency: 'PKR', value: 25.5 });
    expect(event.event_time).toBeGreaterThan(Math.floor(Date.now() / 1000) - 60);
  });

  it('omits custom_data when the value is not a positive finite number', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    const fetchMock = stubUrlFetch({
      '/8000000099/events': { payload: {} }, // events_received missing → defaults to 1
    });

    const result = await sendMetaConversionsEvent({
      datasetId: '8000000099',
      eventName: 'Lead',
      value: 0,
      actionSource: 'business_messaging',
    });
    expect(result.ok).toBe(true);
    expect(result.eventsReceived).toBe(1); // events_received missing → 1
    expect(result.fbtraceId).toBeUndefined();

    const init = fetchMock.mock.calls[0][1] as any;
    const [event] = JSON.parse(init.body).data;
    expect(event.custom_data).toBeUndefined(); // value 0 → omitted
    expect(event.action_source).toBe('business_messaging');
    expect(event.user_data).toEqual({}); // no email/phone/externalId → empty
  });

  it('includes lead_id when a leadId is provided', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    const fetchMock = stubUrlFetch({
      '/8000000099/events': { payload: { events_received: 1 } },
    });

    const result = await sendMetaConversionsEvent({
      datasetId: '8000000099',
      eventName: 'Lead',
      leadId: 'lead-123',
    });
    expect(result.ok).toBe(true);

    const init = fetchMock.mock.calls[0][1] as any;
    const [event] = JSON.parse(init.body).data;
    expect(event.user_data).toEqual({ lead_id: ['lead-123'] });
  });

  it('falls back to the configured dataset id and keeps a valid event source url', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    const fetchMock = stubUrlFetch({
      '/8000000004/events': { payload: { events_received: 1 } },
    });

    const result = await sendMetaConversionsEvent(
      {
        eventName: 'ViewContent',
        eventSourceUrl: 'https://playbeat.digital/pricing',
      },
      makeCfWhatsApp({ datasetId: '8000000004' }),
    );
    expect(result.datasetId).toBe('8000000004');
    const init = fetchMock.mock.calls[0][1] as any;
    const [event] = JSON.parse(init.body).data;
    expect(event.event_source_url).toBe('https://playbeat.digital/pricing');
  });

  it('maps Graph error payloads to a failed dispatch result', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    stubUrlFetch({
      '/8000000099/events': {
        ok: false,
        status: 400,
        payload: { error: { message: 'Invalid parameter', type: 'OAuthException', code: 190 } },
      },
    });

    const result = await sendMetaConversionsEvent({
      datasetId: '8000000099',
      eventName: 'Purchase',
    });
    expect(result.ok).toBe(false);
    expect(result.eventsReceived).toBe(0);
    expect(result.error).toEqual({
      endpoint: '/8000000099/events',
      message: 'Invalid parameter',
      type: 'OAuthException',
      code: 190,
      subcode: null,
    });
  });

  it('falls back to an HTTP status message when the error body is unreadable', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    stubUrlFetch({
      '/8000000099/events': { ok: false, status: 500, badJson: true },
    });

    const result = await sendMetaConversionsEvent({
      datasetId: '8000000099',
      eventName: 'Purchase',
    });
    expect(result.ok).toBe(false);
    expect(result.error).toEqual({
      endpoint: '/8000000099/events',
      message: 'Meta Graph API HTTP 500',
      type: 'GraphException',
      code: 500,
      subcode: null,
    });
  });
});

/* ------------------------------------------------------------------ */
/* sendWhatsAppCloudMessage                                            */
/* ------------------------------------------------------------------ */

describe('sendWhatsAppCloudMessage', () => {
  it('throws when META_ACCESS_TOKEN is not configured', async () => {
    stubMetaEnv();
    await expect(
      sendWhatsAppCloudMessage({ phoneNumberId: '3000000011', to: '923001234567', body: 'hi' }),
    ).rejects.toThrow('META_ACCESS_TOKEN is not configured in Settings > Secrets.');
  });

  it('rejects unsafe phone number ids and malformed recipients', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    await expect(
      sendWhatsAppCloudMessage({ phoneNumberId: 'abc', to: '923001234567', body: 'hi' }),
    ).rejects.toThrow('Valid numeric WhatsApp Phone Number ID is required');
    await expect(
      sendWhatsAppCloudMessage({ to: '923001234567', body: 'hi' }), // no id configured
    ).rejects.toThrow('Valid numeric WhatsApp Phone Number ID is required');
    await expect(
      sendWhatsAppCloudMessage({ phoneNumberId: '3000000011', to: '12345', body: 'hi' }),
    ).rejects.toThrow('Recipient phone number must contain 7–16 digits');
    await expect(
      sendWhatsAppCloudMessage({ phoneNumberId: '3000000011', to: '12345678901234567', body: 'hi' }),
    ).rejects.toThrow('Recipient phone number must contain 7–16 digits');
  });

  it('sends a normalized text message and captures the message id', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    const fetchMock = stubUrlFetch({
      '/3000000011/messages': {
        payload: { contacts: [{ wa_id: '923001234567' }], messages: [{ id: 'wamid.abc123' }] },
      },
    });

    const result = await sendWhatsAppCloudMessage({
      phoneNumberId: '3000000011',
      to: '+92 (300) 123-4567', // punctuation stripped → E.164 digits
      body: 'Hello from Playbeat',
    });

    expect(result).toEqual({
      ok: true,
      phoneNumberId: '3000000011',
      to: '923001234567',
      messageId: 'wamid.abc123',
      waId: '923001234567',
    });

    const init = fetchMock.mock.calls[0][1] as any;
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe(`Bearer ${META_TOKEN}`);
    expect(JSON.parse(init.body)).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '923001234567',
      type: 'text',
      text: { preview_url: false, body: 'Hello from Playbeat' },
    });
  });

  it('sends a template message with defaults and explicit language codes', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    const fetchMock = stubUrlFetch({
      '/3000000011/messages': { payload: { contacts: [{ wa_id: '923001234567' }] } },
    });

    const result = await sendWhatsAppCloudMessage({
      phoneNumberId: '3000000011',
      to: '923001234567',
      mode: 'template',
      templateName: 'order_update',
      languageCode: 'en',
    });
    expect(result.ok).toBe(true);
    expect(result.messageId).toBeUndefined(); // messages array missing

    const init = fetchMock.mock.calls[0][1] as any;
    expect(JSON.parse(init.body)).toEqual({
      messaging_product: 'whatsapp',
      to: '923001234567',
      type: 'template',
      template: { name: 'order_update', language: { code: 'en' } },
    });
  });

  it('defaults the template to hello_world / en_US', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    const fetchMock = stubUrlFetch({
      '/3000000011/messages': { payload: {} },
    });

    const result = await sendWhatsAppCloudMessage({
      phoneNumberId: '3000000011',
      to: '923001234567',
      mode: 'template',
    });
    expect(result.ok).toBe(true);
    const init = fetchMock.mock.calls[0][1] as any;
    expect(JSON.parse(init.body).template).toEqual({ name: 'hello_world', language: { code: 'en_US' } });
  });

  it('rejects invalid template names and text bodies', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    await expect(
      sendWhatsAppCloudMessage({
        phoneNumberId: '3000000011',
        to: '923001234567',
        mode: 'template',
        templateName: 'Bad-Name',
      }),
    ).rejects.toThrow('Template name must contain lowercase letters, digits, or underscores.');
    await expect(
      sendWhatsAppCloudMessage({ phoneNumberId: '3000000011', to: '923001234567', body: '   ' }),
    ).rejects.toThrow('Message text must be 1–1024 characters.');
    await expect(
      sendWhatsAppCloudMessage({ phoneNumberId: '3000000011', to: '923001234567', body: 'x'.repeat(1025) }),
    ).rejects.toThrow('Message text must be 1–1024 characters.');
  });

  it('uses the phone number id from the Cloudflare KV slice when env/input omit it', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    const fetchMock = stubUrlFetch({
      '/3000000012/messages': { payload: { messages: [{ id: 'wamid.kv' }] } },
    });

    const result = await sendWhatsAppCloudMessage(
      { to: '923001234567', body: 'hi' },
      makeCfWhatsApp({ waPhoneNumberId: '3000000012' }),
    );
    expect(result).toMatchObject({ ok: true, phoneNumberId: '3000000012', messageId: 'wamid.kv' });
    expect(String(fetchMock.mock.calls[0][0])).toContain('/3000000012/messages');
  });

  it('maps Graph error payloads to a failed send result', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    stubUrlFetch({
      '/3000000011/messages': {
        ok: false,
        status: 403,
        payload: { error: { message: 'Recipient not on WhatsApp', type: 'OAuthException', code: 131047 } },
      },
    });

    const result = await sendWhatsAppCloudMessage({
      phoneNumberId: '3000000011',
      to: '+92 300 123-4567',
      body: 'hi',
    });
    expect(result.ok).toBe(false);
    expect(result.to).toBe('923001234567'); // still normalized
    expect(result.error).toEqual({
      endpoint: '/3000000011/messages',
      message: 'Recipient not on WhatsApp',
      type: 'OAuthException',
      code: 131047,
      subcode: null,
    });
  });
});

/* ------------------------------------------------------------------ */
/* getGcpConfig                                                        */
/* ------------------------------------------------------------------ */

describe('getGcpConfig', () => {
  it('returns the default project id and unconfigured oauth when env is empty', () => {
    vi.stubEnv('GOOGLE_CLOUD_PROJECT_ID', '');
    vi.stubEnv('GOOGLE_CLOUD_API_KEY', '');
    vi.stubEnv('GOOGLE_CLIENT_ID', '');
    vi.stubEnv('GOOGLE_CLIENT_SECRET', '');
    expect(getGcpConfig()).toEqual({
      projectId: 'eternal-concept-516821-r3',
      apiKey: '',
      clientId: '',
      clientSecret: '',
      oauthConfigured: false,
    });
  });

  it('trims env values and reports oauthConfigured', () => {
    vi.stubEnv('GOOGLE_CLOUD_PROJECT_ID', '  proj-x  ');
    vi.stubEnv('GOOGLE_CLOUD_API_KEY', '  gcp-key  ');
    vi.stubEnv('GOOGLE_CLIENT_ID', '  cid  ');
    vi.stubEnv('GOOGLE_CLIENT_SECRET', '  secret  ');
    expect(getGcpConfig()).toEqual({
      projectId: 'proj-x',
      apiKey: 'gcp-key',
      clientId: 'cid',
      clientSecret: 'secret',
      oauthConfigured: true,
    });
  });

  it('reports oauthConfigured false when only the client id is set', () => {
    vi.stubEnv('GOOGLE_CLOUD_PROJECT_ID', '');
    vi.stubEnv('GOOGLE_CLIENT_ID', 'cid');
    vi.stubEnv('GOOGLE_CLIENT_SECRET', '');
    expect(getGcpConfig().oauthConfigured).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* getGcpOverview                                                      */
/* ------------------------------------------------------------------ */

describe('getGcpOverview', () => {
  it('returns the catalog shape and exposes all restricted APIs', () => {
    expect(GCP_RESTRICTED_APIS.length).toBeGreaterThan(30);
    expect(GCP_RESTRICTED_APIS[0]).toEqual({
      serviceName: 'adsense.googleapis.com',
      label: 'AdSense Management API',
      category: 'AI, AdSense & Platform',
    });
  });

  it('returns a not-connected overview without fetching when there is no session', async () => {
    vi.stubEnv('GOOGLE_CLOUD_PROJECT_ID', 'proj-1');
    vi.stubEnv('GOOGLE_CLOUD_API_KEY', 'gcp-key');
    vi.stubEnv('GOOGLE_CLIENT_ID', '');
    vi.stubEnv('GOOGLE_CLIENT_SECRET', '');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const overview = await getGcpOverview(null);
    expect(overview).toMatchObject({
      projectId: 'proj-1',
      apiKeyConfigured: true,
      apiKeyHashPrefix: sha256Prefix('gcp-key'),
      oauthConfigured: false,
      oauthClientId: null,
      oauthConnected: false,
      hasCloudScope: false,
      configuredApisCount: GCP_RESTRICTED_APIS.length,
      enabledServices: [],
      storageBuckets: [],
      bigQueryDatasets: [],
      recentLogs: [],
      errors: [],
    });
    expect(overview.restrictedApisCatalog).toBe(GCP_RESTRICTED_APIS);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stays disconnected when the session lacks a cloud scope', async () => {
    vi.stubEnv('GOOGLE_CLOUD_PROJECT_ID', '');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const overview = await getGcpOverview({ accessToken: 'tok', grantedScopes: ['email', 'profile'] });
    expect(overview.oauthConnected).toBe(true);
    expect(overview.hasCloudScope).toBe(false);
    expect(overview.projectId).toBe('eternal-concept-516821-r3');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('aggregates services, buckets, datasets and logs on a fully successful sweep', async () => {
    vi.stubEnv('GOOGLE_CLOUD_PROJECT_ID', 'proj-1');
    vi.stubEnv('GOOGLE_CLOUD_API_KEY', 'gcp-key');
    vi.stubEnv('GOOGLE_CLIENT_ID', 'cid');
    vi.stubEnv('GOOGLE_CLIENT_SECRET', 'secret');
    const fetchMock = stubUrlFetch({
      'serviceusage.googleapis.com': {
        payload: {
          services: [
            {
              name: 'projects/proj-1/services/bigquery.googleapis.com',
              state: 'ENABLED',
              config: { title: 'BigQuery API' },
            },
            { name: 'projects/proj-1/services/custom.googleapis.com', state: 'ENABLED' }, // no config → title = name
          ],
        },
      },
      'storage.googleapis.com/storage/v1/b': {
        payload: {
          items: [
            { name: 'bucket-a', location: 'US', storageClass: 'STANDARD' }, // no id → falls back to name
            { id: 'bucket-b-id', location: 'EU', storageClass: 'NEARLINE' }, // no name → ''
          ],
        },
      },
      'bigquery.googleapis.com': {
        payload: {
          datasets: [
            { id: 'ds-1', datasetReference: { datasetId: 'leads' }, location: 'EU' },
            { id: 'ds-2' }, // no reference → datasetId = id; no location → US
          ],
        },
      },
      'logging.googleapis.com': {
        payload: {
          entries: [
            {
              timestamp: '2025-01-01T00:00:00Z',
              severity: 'ERROR',
              logName: 'projects/proj-1/logs/stdout',
              textPayload: 'hello log',
            },
            {
              timestamp: '2025-01-02T00:00:00Z',
              protoPayload: { serviceName: 'service-x', methodName: 'method-y' },
            },
            { timestamp: '2025-01-03T00:00:00Z', jsonPayload: { a: 1 } },
            {}, // bare entry → severity DEFAULT, logName cloud-log, summary '{}'
          ],
        },
      },
    });

    const overview = await getGcpOverview({
      accessToken: 'tok',
      grantedScopes: ['https://www.googleapis.com/auth/cloud-platform'],
    });

    expect(overview.oauthConnected).toBe(true);
    expect(overview.hasCloudScope).toBe(true);
    expect(overview.oauthConfigured).toBe(true);
    expect(overview.oauthClientId).toBe('cid');
    expect(overview.errors).toEqual([]);

    expect(overview.enabledServices).toEqual([
      { name: 'bigquery.googleapis.com', title: 'BigQuery API', state: 'ENABLED' },
      {
        name: 'custom.googleapis.com',
        title: 'projects/proj-1/services/custom.googleapis.com',
        state: 'ENABLED',
      },
    ]);
    expect(overview.storageBuckets).toEqual([
      { id: 'bucket-a', name: 'bucket-a', location: 'US', storageClass: 'STANDARD' },
      { id: 'bucket-b-id', name: '', location: 'EU', storageClass: 'NEARLINE' },
    ]);
    expect(overview.bigQueryDatasets).toEqual([
      { id: 'ds-1', datasetId: 'leads', location: 'EU' },
      { id: 'ds-2', datasetId: 'ds-2', location: 'US' },
    ]);
    expect(overview.recentLogs).toEqual([
      { timestamp: '2025-01-01T00:00:00Z', severity: 'ERROR', logName: 'stdout', summary: 'hello log' },
      {
        timestamp: '2025-01-02T00:00:00Z',
        severity: 'DEFAULT',
        logName: 'cloud-log',
        summary: 'service-x · method-y',
      },
      { timestamp: '2025-01-03T00:00:00Z', severity: 'DEFAULT', logName: 'cloud-log', summary: '{"a":1}' },
      { timestamp: '', severity: 'DEFAULT', logName: 'cloud-log', summary: '{}' },
    ]);

    // Request shaping: Bearer header, user project, API key and the POST logging body.
    const serviceCall = fetchMock.mock.calls.find(([u]) => String(u).includes('serviceusage'))!;
    expect(String(serviceCall[0])).toContain(
      'https://serviceusage.googleapis.com/v1/projects/proj-1/services',
    );
    expect(new URL(String(serviceCall[0])).searchParams.get('key')).toBe('gcp-key');
    expect((serviceCall[1] as any).headers).toMatchObject({
      Accept: 'application/json',
      Authorization: 'Bearer tok',
      'X-Goog-User-Project': 'proj-1',
    });
    expect((serviceCall[1] as any).headers['Content-Type']).toBeUndefined(); // GET → no body header

    const logsCall = fetchMock.mock.calls.find(
      ([u]) => String(u).includes('entries%3Alist') || String(u).includes('logging.googleapis.com'),
    )!;
    expect((logsCall[1] as any).method).toBe('POST');
    expect((logsCall[1] as any).headers['Content-Type']).toBe('application/json');
    expect(JSON.parse((logsCall[1] as any).body)).toEqual({
      resourceNames: ['projects/proj-1'],
      orderBy: 'timestamp desc',
      pageSize: 12,
    });
  });

  it('recognizes bigquery scopes and collects per-endpoint errors, including unreadable JSON', async () => {
    vi.stubEnv('GOOGLE_CLOUD_PROJECT_ID', 'proj-1');
    vi.stubEnv('GOOGLE_CLOUD_API_KEY', '');
    vi.stubEnv('GOOGLE_CLIENT_ID', '');
    vi.stubEnv('GOOGLE_CLIENT_SECRET', '');
    stubUrlFetch({
      'serviceusage.googleapis.com': { payload: {} }, // ok but no services → stays empty, no error
      'storage.googleapis.com/storage/v1/b': {
        ok: false,
        status: 403,
        payload: { error: { message: 'no buckets' } },
      },
      'bigquery.googleapis.com': { ok: false, status: 500, badJson: true }, // JSON fails → HTTP status message
      'logging.googleapis.com': {
        ok: false,
        status: 403,
        payload: { error: { message: 'logs denied' } },
      },
    });

    const overview = await getGcpOverview({
      accessToken: 'tok',
      grantedScopes: ['https://www.googleapis.com/auth/bigquery'], // scope check includes 'bigquery'
    });

    expect(overview.hasCloudScope).toBe(true);
    expect(overview.apiKeyConfigured).toBe(false);
    expect(overview.apiKeyHashPrefix).toBeNull();
    expect(overview.enabledServices).toEqual([]);
    expect(overview.errors).toEqual([
      'Cloud Storage: no buckets',
      'BigQuery: Google Cloud request failed (500)',
      'Cloud Logging: logs denied',
    ]);
  });

  it('collects the Service Usage error when the services sweep fails', async () => {
    vi.stubEnv('GOOGLE_CLOUD_PROJECT_ID', 'proj-1');
    stubUrlFetch({
      'serviceusage.googleapis.com': {
        ok: false,
        status: 403,
        payload: { error: { message: 'services denied' } },
      },
    });

    const overview = await getGcpOverview({
      accessToken: 'tok',
      grantedScopes: ['https://www.googleapis.com/auth/logging'], // scope check includes 'logging'
    });
    expect(overview.enabledServices).toEqual([]);
    expect(overview.errors).toEqual(['Service Usage: services denied']);
  });
});

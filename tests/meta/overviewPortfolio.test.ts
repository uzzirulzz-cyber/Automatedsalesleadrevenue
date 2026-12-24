// tests/meta/overviewPortfolio.test.ts — getMetaOverview verified-portfolio merge
// tests, extracted verbatim from tests/metaGcp.test.ts. Same describe title as
// tests/meta/overview.test.ts; the original describe was split for the <500 LOC
// per-file limit, preserving every it() once and in relative order.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getMetaOverview } from '../../server/meta/index.ts';
import { META_TOKEN, makeCfWhatsApp, sha256Prefix, stubMetaEnv, stubUrlFetch } from './helpers.ts';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('getMetaOverview', () => {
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

import type {
  CloudflareWhatsAppStatus,
  MetaDeclaredAsset,
  MetaOverview,
  MetaVerifiedCatalog,
  MetaVerifiedPage,
  MetaVerifiedWaba,
} from '../../src/types.ts';
import { ADMIN_DECLARED_ASSETS, getMetaEnvConfig, META_GRAPH_VERSION, SAFE_META_ID_RE } from './config.ts';
import { metaGraphFetch, type MetaWabaRecord, sha256Prefix } from './graphClient.ts';

export async function getMetaOverview(cfWhatsApp?: CloudflareWhatsAppStatus | null): Promise<MetaOverview> {
  const cfg = getMetaEnvConfig(cfWhatsApp);

  const declaredAssets: MetaDeclaredAsset[] = ADMIN_DECLARED_ASSETS.map((item) => ({
    ...item,
    verificationStatus: 'assigned_in_meta',
  }));

  const overview: MetaOverview = {
    verifiedAt: new Date().toISOString(),
    graphApiVersion: META_GRAPH_VERSION,
    tokenConfigured: Boolean(cfg.accessToken),
    tokenHashPrefix: cfg.accessToken ? sha256Prefix(cfg.accessToken) : null,
    systemUser: {
      id: cfg.systemUserId,
      name: 'Admin',
      role: 'Admin access',
      verifiedLive: false,
    },
    configuredIds: {
      wabaId: cfg.wabaId,
      waPhoneNumberId: cfg.waPhoneNumberId,
      datasetId: cfg.datasetId,
      pixelId: cfg.pixelId,
      pageId: cfg.pageId,
      igAccountId: cfg.igAccountId,
      catalogId: cfg.catalogId,
      source: cfg.source,
    },
    graphStatus: cfg.accessToken ? 'error' : 'unconfigured',
    graphError: null,
    permissions: [],
    verifiedPages: [],
    verifiedWabas: [],
    verifiedApps: [],
    verifiedPixels: [],
    verifiedDatasets: [],
    verifiedCreativeFolders: [],
    verifiedLeadAccess: null,
    verifiedCatalogs: [],
    verifiedDataset: null,
    declaredPortfolioAssets: declaredAssets,
  };

  if (!cfg.accessToken) {
    return overview;
  }

  const meRes = await metaGraphFetch<{ id?: string; name?: string }>('/me?fields=id,name', cfg.accessToken);

  if (!meRes.ok) {
    const err = meRes.error!;
    overview.graphError = err;
    overview.graphStatus =
      err.code === 200 || err.subcode === 5258005 || /blocked/i.test(err.message) ? 'blocked' : 'error';
    return overview;
  }

  overview.graphStatus = 'verified';
  overview.systemUser.liveId = meRes.data?.id;
  overview.systemUser.liveName = meRes.data?.name;

  const wabaFields =
    'id,name,currency,account_review_status,phone_numbers{id,display_phone_number,verified_name,quality_rating,code_verification_status}';
  const [permRes, pagesRes, wabaRes, configuredWabaRes, catalogsRes, datasetRes, systemUserRes] =
    await Promise.all([
      metaGraphFetch<{ data?: Array<{ permission: string; status: string }> }>(
        '/me/permissions',
        cfg.accessToken,
      ),
      metaGraphFetch<{
        data?: Array<{
          id: string;
          name: string;
          category?: string;
          fan_count?: number;
          instagram_business_account?: {
            id: string;
            username: string;
            followers_count?: number;
            media_count?: number;
          };
        }>;
      }>(
        '/me/accounts?fields=id,name,category,fan_count,instagram_business_account{id,username,followers_count,media_count}',
        cfg.accessToken,
      ),
      metaGraphFetch<{ data?: MetaWabaRecord[] }>(
        `/me/assigned_whatsapp_business_accounts?fields=${wabaFields}`,
        cfg.accessToken,
      ),
      SAFE_META_ID_RE.test(cfg.wabaId)
        ? metaGraphFetch<MetaWabaRecord>(`/${cfg.wabaId}?fields=${wabaFields}`, cfg.accessToken)
        : Promise.resolve(null),
      metaGraphFetch<{
        data?: Array<{ id: string; name: string; product_count?: number }>;
      }>('/me/assigned_product_catalogs?fields=id,name,product_count', cfg.accessToken),
      SAFE_META_ID_RE.test(cfg.datasetId)
        ? metaGraphFetch<{ id: string; name?: string; last_fired_time?: string }>(
            `/${cfg.datasetId}?fields=id,name,last_fired_time`,
            cfg.accessToken,
          )
        : Promise.resolve(null),
      SAFE_META_ID_RE.test(cfg.systemUserId)
        ? metaGraphFetch<{ id?: string; name?: string }>(
            `/${cfg.systemUserId}?fields=id,name`,
            cfg.accessToken,
          )
        : Promise.resolve(null),
    ]);

  const graphUserId = meRes.data?.id;
  const leadPageId = pagesRes.ok ? pagesRes.data?.data?.[0]?.id : undefined;
  const [
    businessOwnedWabaRes,
    businessClientWabaRes,
    appsRes,
    pixelsRes,
    datasetsRes,
    creativeFoldersRes,
    pageUsersRes,
  ] = await Promise.all([
    SAFE_META_ID_RE.test(cfg.businessId)
      ? metaGraphFetch<{ data?: MetaWabaRecord[] }>(
          `/${cfg.businessId}/owned_whatsapp_business_accounts?fields=${wabaFields}&limit=100`,
          cfg.accessToken,
        )
      : Promise.resolve(null),
    SAFE_META_ID_RE.test(cfg.businessId)
      ? metaGraphFetch<{ data?: MetaWabaRecord[] }>(
          `/${cfg.businessId}/client_whatsapp_business_accounts?fields=${wabaFields}&limit=100`,
          cfg.accessToken,
        )
      : Promise.resolve(null),
    SAFE_META_ID_RE.test(cfg.businessId) && graphUserId
      ? metaGraphFetch<{ data?: Array<{ id: string; name: string }> }>(
          `/${graphUserId}/assigned_applications?business=${cfg.businessId}&fields=id,name&limit=100`,
          cfg.accessToken,
        )
      : Promise.resolve(null),
    SAFE_META_ID_RE.test(cfg.businessId) && graphUserId
      ? metaGraphFetch<{ data?: Array<{ id: string; name: string; tasks?: string[] }> }>(
          `/${graphUserId}/assigned_ads_pixels?business=${cfg.businessId}&fields=id,name,tasks&limit=100`,
          cfg.accessToken,
        )
      : Promise.resolve(null),
    SAFE_META_ID_RE.test(cfg.businessId) && graphUserId
      ? metaGraphFetch<{ data?: Array<{ id: string; name: string; tasks?: string[] }> }>(
          `/${graphUserId}/assigned_offline_conversion_data_sets?business=${cfg.businessId}&fields=id,name,tasks&limit=100`,
          cfg.accessToken,
        )
      : Promise.resolve(null),
    SAFE_META_ID_RE.test(cfg.businessId) && graphUserId
      ? metaGraphFetch<{ data?: Array<{ id: string; name: string; tasks?: string[] }> }>(
          `/${graphUserId}/assigned_creative_folders?business=${cfg.businessId}&fields=id,name,tasks&limit=100`,
          cfg.accessToken,
        )
      : Promise.resolve(null),
    SAFE_META_ID_RE.test(cfg.businessId) && leadPageId
      ? metaGraphFetch<{ data?: Array<{ id: string; name: string; tasks?: string[] }> }>(
          `/${leadPageId}/assigned_users?business=${cfg.businessId}&fields=id,name,tasks&limit=100`,
          cfg.accessToken,
        )
      : Promise.resolve(null),
  ]);

  if (systemUserRes?.ok && systemUserRes.data?.id === cfg.systemUserId) {
    overview.systemUser.verifiedLive = true;
    overview.systemUser.liveId = systemUserRes.data.id;
    overview.systemUser.liveName = systemUserRes.data.name || meRes.data?.name;
  }

  if (permRes.ok && Array.isArray(permRes.data?.data)) {
    overview.permissions = permRes.data.data;
  }

  if (pagesRes.ok && Array.isArray(pagesRes.data?.data)) {
    overview.verifiedPages = pagesRes.data.data.map((p): MetaVerifiedPage => ({
      id: p.id,
      name: p.name,
      category: p.category,
      fanCount: typeof p.fan_count === 'number' ? p.fan_count : undefined,
      instagramAccount: p.instagram_business_account
        ? {
            id: p.instagram_business_account.id,
            username: p.instagram_business_account.username,
            followersCount: p.instagram_business_account.followers_count,
            mediaCount: p.instagram_business_account.media_count,
          }
        : null,
    }));
  }

  const wabas = new Map<string, MetaWabaRecord>();
  for (const result of [wabaRes, businessOwnedWabaRes, businessClientWabaRes]) {
    if (result?.ok && Array.isArray(result.data?.data)) {
      for (const waba of result.data.data) wabas.set(waba.id, waba);
    }
  }
  if (configuredWabaRes?.ok && configuredWabaRes.data?.id) {
    wabas.set(configuredWabaRes.data.id, configuredWabaRes.data);
  }

  overview.verifiedWabas = Array.from(wabas.values()).map((w): MetaVerifiedWaba => ({
    id: w.id,
    name: w.name,
    currency: w.currency,
    reviewStatus: w.account_review_status,
    phoneNumbers: Array.isArray(w.phone_numbers?.data)
      ? w.phone_numbers.data.map((pn) => ({
          id: pn.id,
          displayPhoneNumber: pn.display_phone_number,
          verifiedName: pn.verified_name,
          qualityRating: pn.quality_rating,
          codeVerificationStatus: pn.code_verification_status,
        }))
      : [],
  }));

  if (overview.verifiedWabas.length > 0) {
    if (!overview.configuredIds.wabaId && overview.verifiedWabas[0]?.id) {
      overview.configuredIds.wabaId = overview.verifiedWabas[0].id;
    }
    const firstPhone = overview.verifiedWabas.flatMap((w) => w.phoneNumbers)[0];
    if (!overview.configuredIds.waPhoneNumberId && firstPhone?.id) {
      overview.configuredIds.waPhoneNumberId = firstPhone.id;
    }
  }

  if (appsRes?.ok && Array.isArray(appsRes.data?.data)) {
    overview.verifiedApps = appsRes.data.data;
  }
  if (pixelsRes?.ok && Array.isArray(pixelsRes.data?.data)) {
    overview.verifiedPixels = pixelsRes.data.data;
  }
  if (creativeFoldersRes?.ok && Array.isArray(creativeFoldersRes.data?.data)) {
    overview.verifiedCreativeFolders = creativeFoldersRes.data.data;
  }
  if (pageUsersRes?.ok && Array.isArray(pageUsersRes.data?.data)) {
    const leadUser = pageUsersRes.data.data.find(
      (user) => user.id === graphUserId && user.tasks?.includes('MANAGE_LEADS'),
    );
    if (leadPageId && graphUserId && leadUser) {
      overview.verifiedLeadAccess = {
        pageId: leadPageId,
        systemUserId: graphUserId,
        tasks: leadUser.tasks || [],
      };
    }
  }

  if (catalogsRes.ok && Array.isArray(catalogsRes.data?.data)) {
    overview.verifiedCatalogs = catalogsRes.data.data.map((c): MetaVerifiedCatalog => ({
      id: c.id,
      name: c.name,
      productCount: typeof c.product_count === 'number' ? c.product_count : undefined,
    }));
  }

  const datasets = new Map<string, { id: string; name: string; lastFiredTime?: string }>();
  if (datasetsRes?.ok && Array.isArray(datasetsRes.data?.data)) {
    for (const dataset of datasetsRes.data.data) {
      datasets.set(dataset.id, { id: dataset.id, name: dataset.name });
    }
  }
  if (datasetRes?.ok && datasetRes.data?.id) {
    datasets.set(datasetRes.data.id, {
      id: datasetRes.data.id,
      name: datasetRes.data.name || datasetRes.data.id,
      lastFiredTime: datasetRes.data.last_fired_time,
    });
  }
  overview.verifiedDatasets = Array.from(datasets.values());
  overview.verifiedDataset =
    overview.verifiedDatasets.find((dataset) => dataset.id === cfg.datasetId) ||
    overview.verifiedDatasets[0] ||
    null;

  // Upgrade Business Suite assignments when the Graph API returns the same asset.
  overview.declaredPortfolioAssets = declaredAssets.map((asset) => {
    const normName = asset.name.trim().toLowerCase();
    if (asset.category === 'Facebook Page') {
      const match = overview.verifiedPages.find((p) => p.name.trim().toLowerCase() === normName);
      if (match) return { ...asset, verificationStatus: 'verified_live', verifiedId: match.id };
    }
    if (asset.category === 'Instagram Account') {
      const match = overview.verifiedPages.find(
        (p) => p.instagramAccount?.username.toLowerCase() === normName,
      )?.instagramAccount;
      if (match) return { ...asset, verificationStatus: 'verified_live', verifiedId: match.id };
    }
    if (asset.category === 'App') {
      const match = overview.verifiedApps.find((app) => app.name.trim().toLowerCase() === normName);
      if (match) return { ...asset, verificationStatus: 'verified_live', verifiedId: match.id };
    }
    if (asset.category === 'Lead Access' && overview.verifiedLeadAccess) {
      const leadAccess = overview.verifiedLeadAccess;
      const match = overview.verifiedPages.find(
        (p) => p.id === leadAccess.pageId && p.name.trim().toLowerCase() === normName,
      );
      if (match) return { ...asset, verificationStatus: 'verified_live', verifiedId: match.id };
    }
    if (asset.category === 'WhatsApp Account') {
      const match = overview.verifiedWabas.find((w) => w.name.trim().toLowerCase() === normName);
      if (match) return { ...asset, verificationStatus: 'verified_live', verifiedId: match.id };
    }
    if (asset.category === 'Catalog') {
      const matches = overview.verifiedCatalogs.filter((c) => normName.includes(c.name.trim().toLowerCase()));
      const catalogIndex = Number(asset.name.match(/#(\d+)/)?.[1] || 1) - 1;
      const match = matches[catalogIndex];
      if (match) return { ...asset, verificationStatus: 'verified_live', verifiedId: match.id };
    }
    if (asset.category === 'Pixel') {
      const match = overview.verifiedPixels.find((p) => p.name.trim().toLowerCase() === normName);
      if (match) return { ...asset, verificationStatus: 'verified_live', verifiedId: match.id };
    }
    if (asset.category === 'Dataset') {
      const match = overview.verifiedDatasets.find((d) => d.name.trim().toLowerCase() === normName);
      if (match) return { ...asset, verificationStatus: 'verified_live', verifiedId: match.id };
    }
    if (asset.category === 'Creative Folder') {
      const match = overview.verifiedCreativeFolders.find(
        (folder) => folder.name.trim().toLowerCase() === normName,
      );
      if (match) return { ...asset, verificationStatus: 'verified_live', verifiedId: match.id };
    }
    return asset;
  });

  return overview;
}

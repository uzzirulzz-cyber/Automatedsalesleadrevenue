import type { CloudflareEcosystemData, LeadStage } from '../../../src/types.ts';
import { cfRequest, getCfEnv } from './client.ts';
import { d1Query } from './d1.ts';
import { extractAdminSettings, extractCrmData, extractKvData, extractSalesAgentData } from './extractors.ts';

/**
 * Orchestrates the full Cloudflare ecosystem snapshot: zones, D1 databases,
 * Workers, CRM (playbeat-sales-agent + playbeat-crm), admin settings, KV
 * orders/Meta config, wallets and WhatsApp counters. Extracted verbatim from
 * the former monolithic server/cloudflare.ts.
 */
export async function getCloudflareEcosystemData(): Promise<CloudflareEcosystemData> {
  const env = getCfEnv();
  const emptyResult: CloudflareEcosystemData = {
    configured: env.apiConfigured,
    verifiedAt: null,
    zones: [],
    d1Databases: [],
    workers: [],
    crm: {
      leads: [],
      quotes: [],
      outreach: [],
      skippedProbeLeadsCount: 0,
    },
    whatsapp: {
      configured: false,
      wabaId: '',
      waPhoneNumberId: '',
      datasetId: '',
      metaAppConnected: false,
      metaAppEmail: '',
      metaDatasetId: '',
      d1ConversationsCount: 0,
      d1MessagesCount: 0,
      d1PhoneNumbersCount: 0,
      d1IntegrationsCount: 0,
      recentMetaLogs: [],
      source: 'Cloudflare D1 (playbeat-crm) + KV (playbeat-digital-kv)',
    },
    wallets: {
      rails: [],
      payments: [],
      orders: [],
      verifiedUsdtBalance: 0,
      settledUsdOrders: 0,
    },
    audits: [],
  };

  if (!env.apiConfigured) {
    return emptyResult;
  }

  try {
    const [zonesRes, d1ListRes, kvListRes, workersRes] = await Promise.allSettled([
      cfRequest<
        Array<{
          id: string;
          name: string;
          status: string;
          name_servers?: string[];
          plan?: { name?: string };
          paused?: boolean;
        }>
      >('/zones?per_page=50'),
      cfRequest<
        Array<{
          uuid: string;
          name: string;
          file_size?: number;
          created_at?: string;
        }>
      >(`/accounts/${env.accountId}/d1/database`),
      cfRequest<Array<{ id: string; title: string }>>(`/accounts/${env.accountId}/storage/kv/namespaces`),
      cfRequest<Array<{ id: string; routes?: unknown[] | null }>>(
        `/accounts/${env.accountId}/workers/scripts`,
      ),
    ]);

    if (zonesRes.status === 'fulfilled' && Array.isArray(zonesRes.value.result)) {
      emptyResult.zones = zonesRes.value.result.map((z) => ({
        id: z.id,
        name: z.name,
        status: z.status,
        nameServers: z.name_servers || [],
        planName: z.plan?.name || 'Cloudflare Edge',
        paused: Boolean(z.paused),
      }));
    }

    if (d1ListRes.status === 'fulfilled' && Array.isArray(d1ListRes.value.result)) {
      emptyResult.d1Databases = d1ListRes.value.result.map((db) => ({
        uuid: db.uuid,
        name: db.name,
        fileSize: Number(db.file_size || 0),
        createdAt: db.created_at || '',
      }));
    }

    if (workersRes.status === 'fulfilled' && Array.isArray(workersRes.value.result)) {
      emptyResult.workers = workersRes.value.result.map((w) => ({
        id: w.id,
        routesCount: Array.isArray(w.routes) ? w.routes.length : 0,
      }));
    }

    const kvList =
      kvListRes.status === 'fulfilled' && Array.isArray(kvListRes.value.result) ? kvListRes.value.result : [];

    const salesAgentDb = emptyResult.d1Databases.find((d) => d.name === 'playbeat-sales-agent');
    const crmDb = emptyResult.d1Databases.find((d) => d.name === 'playbeat-crm');
    const adminDb = emptyResult.d1Databases.find((d) => d.name === 'playbeat-admin-db');
    const kvNs = kvList.find((k) => k.title === 'playbeat-digital-kv');

    const queries: Array<Promise<void>> = [];

    if (salesAgentDb) {
      queries.push(extractSalesAgentData(env, salesAgentDb, emptyResult));
    }

    if (crmDb) {
      queries.push(extractCrmData(env, crmDb, emptyResult));
    }

    if (adminDb) {
      queries.push(extractAdminSettings(env, adminDb, emptyResult));
    }

    if (kvNs) {
      queries.push(extractKvData(env, kvNs, emptyResult));
    }

    await Promise.all(queries);
    emptyResult.verifiedAt = new Date().toISOString();
    return emptyResult;
  } catch (err: any) {
    emptyResult.error = err?.message || 'Cloudflare ecosystem extraction failed.';
    return emptyResult;
  }
}

export async function updateCloudflareAgentLeadStage(externalId: string, stage: LeadStage): Promise<boolean> {
  const env = getCfEnv();
  if (!env.apiConfigured || !/^PB-L-\d+$/i.test(externalId)) return false;
  try {
    const d1List = await cfRequest<Array<{ uuid: string; name: string }>>(
      `/accounts/${env.accountId}/d1/database`,
    );
    const salesAgentDb = d1List.result?.find((d) => d.name === 'playbeat-sales-agent');
    if (!salesAgentDb) return false;
    await d1Query(env.accountId, salesAgentDb.uuid, 'UPDATE leads SET stage = ? WHERE id = ?', [
      stage,
      externalId,
    ]);
    return true;
  } catch {
    return false;
  }
}

/** Persist an operator-supplied contact in the canonical agent D1 row, not a local shadow copy. */
export async function updateCloudflareAgentLeadEmail(externalId: string, email: string): Promise<boolean> {
  const env = getCfEnv();
  if (!env.apiConfigured || !/^PB-L-\d+$/i.test(externalId)) return false;
  const value = email.trim();
  if (value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return false;
  try {
    const d1List = await cfRequest<Array<{ uuid: string; name: string }>>(
      `/accounts/${env.accountId}/d1/database`,
    );
    const agent = d1List.result?.find((db) => db.name === 'playbeat-sales-agent');
    if (!agent) return false;
    const rows = await d1Query<{ id: string; email: string }>(
      env.accountId,
      agent.uuid,
      'UPDATE leads SET email = ? WHERE id = ? RETURNING id, email',
      [value, externalId],
    );
    return rows.length === 1 && rows[0].id === externalId && rows[0].email === value;
  } catch {
    return false;
  }
}

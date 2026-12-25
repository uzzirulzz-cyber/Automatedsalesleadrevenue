import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getCloudflareEcosystemData,
  updateCloudflareAgentLeadStage,
  updateCloudflareAgentLeadEmail,
} from '../../../server/providers/cloudflare/ecosystem.ts';
import { extractAdminSettings } from '../../../server/providers/cloudflare/extractors.ts';
import {
  ACCOUNT,
  ADMIN_UUID,
  CRM_UUID,
  SALES_UUID,
  TRON_WALLET,
  cfError,
  cfJson,
  hermeticAfterEach,
  hermeticBeforeEach,
  stubCfEnv,
  stubEcosystemFetch,
  stubFetch,
} from './testHelpers.ts';

beforeEach(hermeticBeforeEach);

afterEach(hermeticAfterEach);

describe('ecosystem.ts — getCloudflareEcosystemData', () => {
  it('returns the empty merged shape when unconfigured', async () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', '');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '');
    const { calls } = stubFetch(() => cfJson(null));
    const data = await getCloudflareEcosystemData();
    expect(data.configured).toBe(false);
    expect(data.verifiedAt).toBeNull();
    expect(data.zones).toEqual([]);
    expect(data.d1Databases).toEqual([]);
    expect(data.workers).toEqual([]);
    expect(data.crm.leads).toEqual([]);
    expect(data.crm.quotes).toEqual([]);
    expect(data.crm.outreach).toEqual([]);
    expect(data.crm.skippedProbeLeadsCount).toBe(0);
    expect(data.whatsapp.configured).toBe(false);
    expect(data.whatsapp.d1ConversationsCount).toBe(0);
    expect(data.wallets.rails).toEqual([]);
    expect(data.wallets.payments).toEqual([]);
    expect(data.wallets.orders).toEqual([]);
    expect(data.wallets.verifiedUsdtBalance).toBe(0);
    expect(data.wallets.settledUsdOrders).toBe(0);
    expect(data.audits).toEqual([]);
    expect(data.whatsapp.source).toBe('Cloudflare D1 (playbeat-crm) + KV (playbeat-digital-kv)');
    expect(calls).toHaveLength(0);
  });

  it('merges zones, databases, workers and every extractor slice into one snapshot', async () => {
    stubCfEnv();
    const { calls } = stubEcosystemFetch();
    const data = await getCloudflareEcosystemData();

    expect(data.configured).toBe(true);
    expect(typeof data.verifiedAt).toBe('string');
    expect(data.error).toBeUndefined();

    // Top-level inventory.
    expect(data.zones).toEqual([
      {
        id: 'zone1111111111111',
        name: 'playbeat.digital',
        status: 'active',
        nameServers: ['ns1.cloudflare.com'],
        planName: 'Pro',
        paused: false,
      },
    ]);
    expect(data.d1Databases).toEqual([
      { uuid: SALES_UUID, name: 'playbeat-sales-agent', fileSize: 2048, createdAt: '2025-01-01T00:00:00Z' },
      { uuid: CRM_UUID, name: 'playbeat-crm', fileSize: 4096, createdAt: '2025-01-02T00:00:00Z' },
      { uuid: ADMIN_UUID, name: 'playbeat-admin-db', fileSize: 512, createdAt: '' },
    ]);
    expect(data.workers).toEqual([
      { id: 'worker-1', routesCount: 2 },
      { id: 'worker-2', routesCount: 0 },
    ]);

    // Sales-agent leads: probe row skipped, TRON wallet discovered from notes.
    expect(data.crm.leads).toHaveLength(2);
    const agentLead = data.crm.leads[0];
    expect(agentLead).toMatchObject({
      externalId: 'PB-L-1001',
      name: 'Jane Doe',
      company: 'Acme Logistics',
      email: 'buyer@acme.example',
      phone: 'WhatsApp',
      country: 'KE',
      industry: 'Logistics',
      stage: 'Proposal', // agent stage 'payment' maps to Proposal
      score: 88,
      dealValue: 1200,
      enriched: false,
      whatsappVerified: false,
      followUp: '2025-02-01',
      createdAt: '2025-01-02',
      website: 'https://acme.example',
      source: 'Cloudflare D1 · playbeat-sales-agent',
    });
    expect(agentLead.notes).toContain('official wallet ' + TRON_WALLET);
    expect(typeof agentLead.id).toBe('number');

    // CRM lead mapping.
    const crmLead = data.crm.leads[1];
    expect(crmLead).toMatchObject({
      externalId: 'crm-1',
      name: 'Sam Smith',
      company: 'CRM Co',
      email: 'sam@crmco.example',
      phone: '+254700000000',
      stage: 'Won',
      dealValue: 0,
      enriched: true,
      whatsappVerified: true,
      source: 'Cloudflare D1 · playbeat-crm',
    });
    expect(data.crm.skippedProbeLeadsCount).toBe(2); // one sales-agent + one CRM probe row

    // Quotes and outreach mapping.
    expect(data.crm.quotes).toEqual([
      {
        id: 'Q-1',
        leadId: 'PB-L-1001',
        sku: 'Consulting',
        price: 500,
        status: 'issued',
        reference: 'REF-1',
        createdAt: '2025-01-03',
        sentAt: '2025-01-04',
        source: 'Cloudflare D1 · playbeat-sales-agent',
      },
    ]);
    expect(data.crm.outreach).toEqual([
      {
        id: 'O-1',
        leadId: 'PB-L-1001',
        kind: 'email',
        channel: 'email',
        subject: 'Intro',
        status: 'sent',
        createdAt: '2025-01-05',
        sentAt: null,
        source: 'Cloudflare D1 · playbeat-sales-agent',
      },
    ]);

    // Wallets: payments sum feeds the TRON rail balance; admin settings add bank + e-wallet.
    expect(data.wallets.payments).toHaveLength(1);
    expect(data.wallets.payments[0]).toMatchObject({
      id: 'P-1',
      quoteId: 'Q-1',
      txid: 'tx9f2',
      network: 'TRON-TRC20',
      amountExpected: 500,
      amountOnchain: 495.5,
      status: 'confirmed',
    });
    expect(data.wallets.verifiedUsdtBalance).toBe(0); // status alone cannot settle an amount-mismatched invoice
    const tronRail = data.wallets.rails.find((r) => r.type === 'tron_trc20');
    expect(tronRail).toMatchObject({
      id: 'cf-tron-trc20',
      addressOrAccount: TRON_WALLET,
      networkOrRouting: 'TRON (TRC-20 USDT)',
      currency: 'USDT',
      confirmedBalance: 0,
      source: 'Cloudflare D1 · playbeat-sales-agent',
    });
    const bankRail = data.wallets.rails.find((r) => r.type === 'bank_transfer');
    expect(bankRail).toMatchObject({
      id: 'cf-bank-settlement',
      addressOrAccount: 'HSBC Hong Kong',
      currency: 'USD',
      source: 'Cloudflare D1 · playbeat-admin-db',
    });
    const ewalletRail = data.wallets.rails.find((r) => r.type === 'ewallet');
    expect(ewalletRail).toMatchObject({
      id: 'cf-ewallet-settlement',
      addressOrAccount: 'PB-EWALLET-99',
      source: 'Cloudflare D1 · playbeat-admin-db',
    });
    expect(data.wallets.rails).toHaveLength(3);

    // WhatsApp + KV slices.
    expect(data.whatsapp.configured).toBe(true);
    expect(data.whatsapp.wabaId).toBe('waba-1');
    expect(data.whatsapp.waPhoneNumberId).toBe('phone-1');
    expect(data.whatsapp.datasetId).toBe('ds-1');
    expect(data.whatsapp.metaAppConnected).toBe(true);
    expect(data.whatsapp.metaAppEmail).toBe('meta@example.org');
    expect(data.whatsapp.metaDatasetId).toBe('act-777');
    expect(data.whatsapp.d1ConversationsCount).toBe(12);
    expect(data.whatsapp.d1MessagesCount).toBe(34);
    expect(data.whatsapp.d1PhoneNumbersCount).toBe(2);
    expect(data.whatsapp.d1IntegrationsCount).toBe(1);
    expect(data.whatsapp.recentMetaLogs).toHaveLength(2); // probe meta-log filtered out
    expect(data.whatsapp.recentMetaLogs[0]).toMatchObject({
      id: 'ml-1',
      status: 'delivered',
      channel: 'whatsapp',
    });

    // Orders: probe skipped, PAID sum computed.
    expect(data.wallets.orders).toHaveLength(2);
    expect(data.wallets.orders[0]).toMatchObject({
      orderId: 'ORD-1',
      customerEmail: 'a@shop.example',
      customerMobile: '+254700111222',
      paymentRail: 'USDT',
      channel: 'WhatsApp',
      totalUsd: 100,
      status: 'PAID',
      source: 'Cloudflare KV · playbeat-digital-kv',
    });
    expect(data.wallets.orders[1].channel).toBe('bank_transfer');
    expect(data.wallets.settledUsdOrders).toBe(100);

    // Audits: probe actor filtered.
    expect(data.audits).toHaveLength(1);
    expect(data.audits[0]).toMatchObject({
      id: 'audit-0001-aaa',
      time: '2025-01-08 09:00',
      actor: 'Admin',
      action: 'login · auth (signed in)',
      ip: '10.0.0.1',
      severity: 'info',
    });

    // The four inventory calls plus every per-source query were all stubbed.
    expect(calls.length).toBeGreaterThan(15);
    expect(calls.every((c) => c.url.startsWith('https://api.cloudflare.com/'))).toBe(true);
  });

  it('extractAdminSettings degrades to no rails when the settings query fails', async () => {
    stubCfEnv();
    stubFetch((url) => {
      if (url.pathname === `/client/v4/accounts/${ACCOUNT}/d1/database/${ADMIN_UUID}/query`) {
        return cfError(500, 'd1 unavailable');
      }
      return null;
    });
    const target = {
      wallets: { rails: [], payments: [], orders: [], verifiedUsdtBalance: 0, settledUsdOrders: 0 },
    } as any;
    await expect(
      extractAdminSettings({ accountId: ACCOUNT } as any, { uuid: ADMIN_UUID }, target),
    ).resolves.toBeUndefined();
    expect(target.wallets.rails).toEqual([]);
  });
});

describe('ecosystem.ts — updateCloudflareAgentLeadStage', () => {
  it('returns false when unconfigured or the external id is malformed', async () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', '');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '');
    const { calls } = stubFetch(() => cfJson(null));
    await expect(updateCloudflareAgentLeadStage('PB-L-1', 'Qualified')).resolves.toBe(false);

    stubCfEnv();
    await expect(updateCloudflareAgentLeadStage('not-a-lead-id', 'Qualified')).resolves.toBe(false);
    expect(calls).toHaveLength(0);
  });

  it('returns false when no playbeat-sales-agent database exists', async () => {
    stubCfEnv();
    stubFetch((url) => {
      if (url.pathname === `/client/v4/accounts/${ACCOUNT}/d1/database`) {
        return cfJson([{ uuid: 'uuid-other', name: 'unrelated-db' }]);
      }
      return null;
    });
    await expect(updateCloudflareAgentLeadStage('PB-L-42', 'Won')).resolves.toBe(false);
  });

  it('updates the stage via D1 and returns true on success', async () => {
    stubCfEnv();
    const { calls } = stubFetch((url, call) => {
      if (url.pathname === `/client/v4/accounts/${ACCOUNT}/d1/database` && call.method === 'GET') {
        return cfJson([{ uuid: SALES_UUID, name: 'playbeat-sales-agent' }]);
      }
      if (
        url.pathname === `/client/v4/accounts/${ACCOUNT}/d1/database/${SALES_UUID}/query` &&
        call.method === 'POST'
      ) {
        return cfJson([{ results: [] }]);
      }
      return null;
    });
    await expect(updateCloudflareAgentLeadStage('PB-L-42', 'Qualified')).resolves.toBe(true);
    const update = calls.find((c) => c.method === 'POST')!;
    expect(JSON.parse(update.bodyText)).toEqual({
      sql: 'UPDATE leads SET stage = ? WHERE id = ?',
      params: ['Qualified', 'PB-L-42'],
    });
  });

  it('returns false when the Cloudflare API call throws', async () => {
    stubCfEnv();
    stubFetch(() => {
      throw new Error('network down');
    });
    await expect(updateCloudflareAgentLeadStage('PB-L-42', 'Won')).resolves.toBe(false);
  });
});

describe('canonical agent contact edits', () => {
  it('persists a valid email to the actual legacy record and verifies the returned row', async () => {
    stubCfEnv();
    const { calls } = stubFetch((url, call) => {
      if (url.pathname === `/client/v4/accounts/${ACCOUNT}/d1/database` && call.method === 'GET') {
        return cfJson([{ uuid: SALES_UUID, name: 'playbeat-sales-agent' }]);
      }
      if (call.method === 'POST')
        return cfJson([{ results: [{ id: 'PB-L-42', email: 'office@company.example' }] }]);
      return null;
    });
    await expect(updateCloudflareAgentLeadEmail('PB-L-42', 'office@company.example')).resolves.toBe(true);
    expect(JSON.parse(calls.find((call) => call.method === 'POST')!.bodyText)).toEqual({
      sql: 'UPDATE leads SET email = ? WHERE id = ? RETURNING id, email',
      params: ['office@company.example', 'PB-L-42'],
    });
  });

  it('rejects invalid values and never claims a write with no matching row', async () => {
    stubCfEnv();
    const { calls } = stubFetch((url, call) => {
      if (call.method === 'GET') return cfJson([{ uuid: SALES_UUID, name: 'playbeat-sales-agent' }]);
      return cfJson([{ results: [] }]);
    });
    await expect(updateCloudflareAgentLeadEmail('PB-L-42', 'not-an-email')).resolves.toBe(false);
    expect(calls).toHaveLength(0);
    await expect(updateCloudflareAgentLeadEmail('PB-L-42', 'office@company.example')).resolves.toBe(false);
  });
});

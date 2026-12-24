import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AuditEntry,
  CloudflareEcosystemData,
  EcosystemState,
  Lead,
  LeadStage,
  Transaction,
} from '../src/types.ts';
import { createRouteContext } from '../server/routes/context.ts';
import { mergeCloudflareIntoState } from '../server/routes/mergeState.ts';
import { getCloudflareEcosystemData } from '../server/providers/cloudflare/ecosystem.ts';
import {
  isProbeOrDummyRecord,
  mapAgentStageToLeadStage,
  stableNumericId,
} from '../server/providers/cloudflare/mapping.ts';

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

function makeLead(id: number, source?: string): Lead {
  return {
    id,
    name: `Lead ${id}`,
    company: `Company ${id}`,
    email: `lead${id}@playbeat.digital`,
    phone: '+923001234567',
    country: 'PK',
    industry: 'Technology',
    stage: 'New',
    score: 50,
    dealValue: 1000,
    enriched: true,
    whatsappVerified: true,
    notes: '',
    followUp: '',
    createdAt: '2025-01-01T00:00:00Z',
    ...(source !== undefined ? { source } : {}),
  };
}

function makeAudit(id: string): AuditEntry {
  return {
    id,
    time: '2025-01-01 10:00',
    actor: 'system',
    action: `action-${id}`,
    ip: '127.0.0.1',
    severity: 'info',
  };
}

function makeBase(overrides: Partial<EcosystemState> = {}): EcosystemState {
  const base: EcosystemState = {
    wallet: {
      usd: 0,
      assets: { BTC: 1.5, ETH: 10, SOL: 50, XRP: 500, BNB: 20, USDT: 6 },
    },
    points: { balance: 10, pending: 2, redeemed: 1, ledger: [] },
    leads: [makeLead(100, 'Manual'), makeLead(101, 'Cloudflare D1 (playbeat-crm)')],
    txs: [
      {
        id: 'local-tx-1',
        type: 'deposit',
        amount: 5,
        asset: 'USDT',
        note: 'local only',
        status: 'completed',
        time: '2024-12-01 00:00',
      },
      {
        id: 'pay-1', // duplicates a CF payment id → dropped from the merge
        type: 'deposit',
        amount: 999,
        asset: 'USDT',
        note: 'stale duplicate',
        status: 'completed',
        time: '2024-12-01 00:00',
      },
    ],
    campaigns: [],
    chats: [],
    activeChat: 0,
    waCounters: { sent: 0, delivered: 0, replies: 0 },
    automationRules: [],
    audits: Array.from({ length: 65 }, (_, i) => makeAudit(`b-${i + 1}`)),
    sessions: [],
    devices: [],
    notifications: [],
    settings: {
      organization: 'PlayBeat Digital',
      domain: 'playbeat.digital',
      plan: 'Enterprise Global',
      baseCurrency: 'USD',
      twoFactorRequired: true,
      amlAutoScreening: true,
      baseLeadCount: 42,
      baseVerifiedCount: 7,
      baseQualifiedCount: 3,
      baseActiveCampaigns: 4,
      baseRevenue30d: 999,
    },
    revenueSeries: { daily: [], weekly: [], monthly: [] },
    communications: { providers: [], conversations: [], messages: [] },
  };
  return { ...base, ...overrides };
}

function makeEco(overrides: Partial<CloudflareEcosystemData> = {}): CloudflareEcosystemData {
  const eco: CloudflareEcosystemData = {
    configured: true,
    verifiedAt: '2025-01-02T03:04:05.000Z',
    zones: [
      {
        id: 'zone-1',
        name: 'paused.example',
        status: 'active',
        nameServers: [],
        planName: 'Free',
        paused: true,
      },
      {
        id: 'zone-2',
        name: 'live.example',
        status: 'active',
        nameServers: [],
        planName: 'Pro',
        paused: false,
      },
      {
        id: 'zone-3',
        name: 'pending.example',
        status: 'pending',
        nameServers: [],
        planName: 'Free',
        paused: false,
      },
    ],
    d1Databases: [
      { uuid: 'd1-uuid-1', name: 'playbeat-crm', fileSize: 250_000, createdAt: '2024-01-01T00:00:00Z' },
    ],
    workers: Array.from({ length: 7 }, (_, i) => ({ id: `worker-${i + 1}`, routesCount: i + 1 })),
    crm: {
      leads: [makeLead(1, 'Cloudflare D1 (playbeat-crm)'), makeLead(2, 'Cloudflare D1 (playbeat-crm)')],
      quotes: [],
      outreach: [
        {
          id: 'o1',
          leadId: '1',
          kind: 'email',
          channel: 'email',
          subject: 'hi',
          status: 'sent',
          createdAt: '2025-01-01T00:00:00Z',
          sentAt: null,
          source: 'Cloudflare D1 (playbeat-crm)',
        },
        {
          id: 'o2',
          leadId: '2',
          kind: 'whatsapp',
          channel: 'whatsapp',
          subject: 'hi',
          status: 'sent',
          createdAt: '2025-01-01T00:00:00Z',
          sentAt: null,
          source: 'Cloudflare D1 (playbeat-crm)',
        },
        {
          id: 'o3',
          leadId: '2',
          kind: 'whatsapp',
          channel: 'whatsapp',
          subject: 'hi',
          status: 'failed',
          createdAt: '2025-01-01T00:00:00Z',
          sentAt: null,
          source: 'Cloudflare D1 (playbeat-crm)',
        },
        {
          id: 'o4',
          leadId: '2',
          kind: 'whatsapp',
          channel: 'whatsapp',
          subject: 'hi',
          status: 'delivered',
          createdAt: '2025-01-01T00:00:00Z',
          sentAt: null,
          source: 'Cloudflare D1 (playbeat-crm)',
        },
      ],
      skippedProbeLeadsCount: 0,
    },
    whatsapp: {
      configured: true,
      wabaId: 'waba',
      waPhoneNumberId: 'phone',
      datasetId: 'ds',
      metaAppConnected: true,
      metaAppEmail: 'ops@playbeat.digital',
      metaDatasetId: 'meta-ds',
      d1ConversationsCount: 12,
      d1MessagesCount: 40,
      d1PhoneNumbersCount: 1,
      d1IntegrationsCount: 1,
      recentMetaLogs: [],
      source: 'Cloudflare D1 (playbeat-crm) + KV (playbeat-digital-kv)',
    },
    wallets: {
      rails: [],
      payments: [
        {
          id: 'pay-1',
          quoteId: 'q1',
          reference: 'REF-1',
          txid: 'tx1',
          network: 'TRON',
          amountExpected: 100,
          amountOnchain: 100.5,
          status: 'confirmed',
          detail: 'TRC20 settled',
          createdAt: '2025-01-02T03:04:56Z',
          source: 'Cloudflare D1 (playbeat-crm)',
        },
        {
          id: 'pay-2',
          quoteId: 'q2',
          reference: 'REF-9',
          txid: 'tx2',
          network: 'TRON',
          amountExpected: 50,
          amountOnchain: 50,
          status: 'rejected',
          detail: '',
          createdAt: '2025-01-03T23:59:59Z',
          source: 'Cloudflare D1 (playbeat-crm)',
        },
      ],
      orders: [
        {
          orderId: 'order-1',
          customerEmail: 'buyer@example.com',
          customerMobile: '+92300',
          paymentRail: 'card',
          channel: 'storefront',
          totalUsd: 250,
          status: 'paid',
          createdAt: '2025-01-04T12:00:00Z',
          source: 'KV (playbeat-digital-kv)',
        },
        {
          orderId: 'order-2',
          customerEmail: 'buyer2@example.com',
          customerMobile: '+92300',
          paymentRail: 'bank',
          channel: 'storefront',
          totalUsd: 75,
          status: 'Pending',
          createdAt: '2025-01-05T01:02:03Z',
          source: 'KV (playbeat-digital-kv)',
        },
      ],
      verifiedUsdtBalance: 500,
      settledUsdOrders: 1250,
    },
    audits: Array.from({ length: 5 }, (_, i) => makeAudit(`cf-a${i + 1}`)),
  };
  return { ...eco, ...overrides };
}

/* ------------------------------------------------------------------ */
/* mergeCloudflareIntoState                                            */
/* ------------------------------------------------------------------ */

describe('mergeCloudflareIntoState', () => {
  it('returns the base state unchanged when Cloudflare is not configured', () => {
    const base = makeBase();
    const eco = makeEco({ configured: false });
    expect(mergeCloudflareIntoState(base, eco)).toBe(base);
  });

  it('merges CF leads plus local-only leads without duplicating CF ids', () => {
    const base = makeBase({
      leads: [
        makeLead(1, 'Manual'), // id dup with CF → dropped
        makeLead(100, 'Manual'), // local-only → kept
        makeLead(101, 'Cloudflare D1 (playbeat-crm)'), // CF-sourced, unknown id → dropped
      ],
    });
    const eco = makeEco();
    const merged = mergeCloudflareIntoState(base, eco);
    expect(merged.leads.map((l) => l.id)).toEqual([1, 2, 100]);
    // The base state is not mutated.
    expect(base.leads.map((l) => l.id)).toEqual([1, 100, 101]);
  });

  it('keeps a local-only lead whose source merely starts with "cloudflare" (case-sensitive)', () => {
    const base = makeBase({ leads: [makeLead(200, 'cloudflare lowercase')] });
    const merged = mergeCloudflareIntoState(base, makeEco());
    expect(merged.leads.map((l) => l.id)).toContain(200);
  });

  it('maps payments and orders into transactions with status rules and time formatting', () => {
    const base = makeBase();
    const merged = mergeCloudflareIntoState(base, makeEco());
    const txs = merged.txs;
    // 2 payments + 2 orders from CF, plus the single local-only tx (pay-1 dup dropped).
    expect(txs.map((t) => t.id)).toEqual(['pay-1', 'pay-2', 'order-1', 'order-2', 'local-tx-1']);

    const confirmed = txs.find((t) => t.id === 'pay-1') as Transaction;
    expect(confirmed).toMatchObject({
      type: 'deposit',
      amount: 100.5,
      asset: 'USDT',
      note: 'TRON · TRC20 settled (confirmed)',
      status: 'completed',
      time: '2025-01-02 03:04',
    });

    const rejected = txs.find((t) => t.id === 'pay-2') as Transaction;
    expect(rejected.note).toBe('TRON · REF-9 (rejected)'); // detail empty → falls back to reference
    expect(rejected.status).toBe('failed');

    const paidOrder = txs.find((t) => t.id === 'order-1') as Transaction;
    expect(paidOrder).toMatchObject({
      type: 'deposit',
      amount: 250,
      asset: 'USD',
      note: 'storefront · buyer@example.com (paid)',
      status: 'completed',
      time: '2025-01-04 12:00',
    });

    const pendingOrder = txs.find((t) => t.id === 'order-2') as Transaction;
    expect(pendingOrder.status).toBe('pending'); // 'Pending' has no 'PAID' substring after uppercase
  });

  it('builds zone, D1 and worker device nodes with the expected status mapping', () => {
    const merged = mergeCloudflareIntoState(makeBase(), makeEco());
    const devices = merged.devices;
    // 3 zones + 1 D1 database + 6 workers (7 provided, sliced to 6).
    expect(devices).toHaveLength(10);

    const [z1, z2, z3] = devices.slice(0, 3);
    expect(z1).toMatchObject({
      id: 'CF-ZONE-1',
      name: 'Cloudflare Zone: paused.example',
      region: 'Global Edge',
      status: 'warning',
      latencyMs: 0,
      loadPct: 0,
    });
    expect(z2).toMatchObject({ id: 'CF-ZONE-2', status: 'online' }); // active, not paused
    expect(z3).toMatchObject({ id: 'CF-ZONE-3', status: 'warning' }); // non-active, not paused

    const d1 = devices.find((d) => d.id === 'CF-D1-1');
    expect(d1).toMatchObject({
      name: 'Cloudflare D1: playbeat-crm',
      region: 'D1 Edge SQL',
      status: 'online',
      loadPct: 25, // min(100, round(250000 / 10000))
    });

    const workerIds = devices.filter((d) => d.id.startsWith('CF-WRK-')).map((d) => d.id);
    expect(workerIds).toEqual(['CF-WRK-1', 'CF-WRK-2', 'CF-WRK-3', 'CF-WRK-4', 'CF-WRK-5', 'CF-WRK-6']);
    expect(devices.find((d) => d.id === 'CF-WRK-1')).toMatchObject({
      name: 'Worker: worker-1',
      region: 'Cloudflare Workers',
      status: 'online',
      loadPct: 10, // routesCount 1 * 10
    });
  });

  it('computes waCounters from outreach sent status and WhatsApp D1 counters', () => {
    const merged = mergeCloudflareIntoState(makeBase(), makeEco());
    expect(merged.waCounters).toEqual({ sent: 2, delivered: 40, replies: 12 });
  });

  it('merges audits (CF first) and caps the result at 60 entries', () => {
    const base = makeBase();
    // base already has 65 audits (b-1..b-65); mark one as a CF duplicate too.
    base.audits[1] = makeAudit('cf-a2');
    const eco = makeEco(); // 5 audits (cf-a1..cf-a5)
    const merged = mergeCloudflareIntoState(base, eco);
    expect(merged.audits).toHaveLength(60);
    expect(merged.audits.slice(0, 5).map((a) => a.id)).toEqual(['cf-a1', 'cf-a2', 'cf-a3', 'cf-a4', 'cf-a5']);
    // The CF duplicate that existed in base is not re-appended.
    expect(merged.audits.filter((a) => a.id === 'cf-a2')).toHaveLength(1);
    expect(merged.audits[5].id).toBe('b-1');
  });

  it('falls back to settledUsdOrders when base wallet usd is 0, keeping other assets', () => {
    const merged = mergeCloudflareIntoState(makeBase(), makeEco());
    expect(merged.wallet.usd).toBe(1250);
    expect(merged.wallet.assets).toEqual({
      BTC: 1.5,
      ETH: 10,
      SOL: 50,
      XRP: 500,
      BNB: 20,
      USDT: 500,
    });
  });

  it('keeps the base wallet usd when it is positive', () => {
    const base = makeBase({
      wallet: { usd: 777, assets: { BTC: 0, ETH: 0, SOL: 0, XRP: 0, BNB: 0, USDT: 0 } },
    });
    const merged = mergeCloudflareIntoState(base, makeEco());
    expect(merged.wallet.usd).toBe(777);
    expect(merged.wallet.assets.USDT).toBe(500);
  });

  it('zeroes base settings counters and sums baseRevenue30d from CF wallets', () => {
    const merged = mergeCloudflareIntoState(makeBase(), makeEco());
    expect(merged.settings).toMatchObject({
      organization: 'PlayBeat Digital',
      plan: 'Enterprise Global',
      baseLeadCount: 0,
      baseVerifiedCount: 0,
      baseQualifiedCount: 0,
      baseActiveCampaigns: 0,
      baseRevenue30d: 1750, // settledUsdOrders 1250 + verifiedUsdtBalance 500
    });
  });

  it('preserves untouched slices of the base state by reference', () => {
    const base = makeBase();
    const merged = mergeCloudflareIntoState(base, makeEco());
    expect(merged.points).toBe(base.points);
    expect(merged.campaigns).toBe(base.campaigns);
    expect(merged.chats).toBe(base.chats);
    expect(merged.sessions).toBe(base.sessions);
    expect(merged.revenueSeries).toBe(base.revenueSeries);
    expect(merged.communications).toBe(base.communications);
    expect(merged.settings.organization).toBe(base.settings.organization);
  });
});

/* ------------------------------------------------------------------ */
/* createRouteContext (server/routes/context.ts)                       */
/* ------------------------------------------------------------------ */

describe('createRouteContext', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('returns an unconfigured, empty ecosystem when CLOUDFLARE_API_TOKEN is unset', async () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', '');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '');

    const direct = await getCloudflareEcosystemData();
    expect(direct.configured).toBe(false);
    expect(direct.verifiedAt).toBeNull();
    expect(direct.error).toBeUndefined();
    expect(direct.zones).toEqual([]);
    expect(direct.d1Databases).toEqual([]);
    expect(direct.workers).toEqual([]);
    expect(direct.crm.leads).toEqual([]);
    expect(direct.crm.quotes).toEqual([]);
    expect(direct.crm.outreach).toEqual([]);
    expect(direct.wallets.payments).toEqual([]);
    expect(direct.wallets.orders).toEqual([]);
    expect(direct.audits).toEqual([]);
    expect(direct.whatsapp.configured).toBe(false);

    const ctx = createRouteContext({ SOME: 'binding' });
    const eco = await ctx.fetchEcosystemCached();
    expect(eco.configured).toBe(false);
    expect(eco.verifiedAt).toBeNull();
  });

  it('passes the sales environment through and exposes the pure merge', () => {
    const salesEnv = { TOKEN: 'abc' };
    const ctx = createRouteContext(salesEnv);
    expect(ctx.salesEnv).toBe(salesEnv);
    const base = makeBase();
    expect(ctx.mergeIntoState(base, makeEco({ configured: false }))).toBe(base);
  });

  describe('ecosystem cache', () => {
    const cfJson = { success: true, result: [] as unknown[] };

    function stubCfFetch() {
      const fetchMock = vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => cfJson,
      }));
      vi.stubGlobal('fetch', fetchMock);
      return fetchMock;
    }

    beforeEach(() => {
      vi.stubEnv('CLOUDFLARE_API_TOKEN', 'unit-test-token');
      vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'unit-test-account');
    });

    it('caches the fetch within the 20s TTL and refetches afterwards', async () => {
      vi.useFakeTimers();
      const fetchMock = stubCfFetch();
      const ctx = createRouteContext(null);

      const first = await ctx.fetchEcosystemCached();
      expect(first.configured).toBe(true);
      expect(first.verifiedAt).toBeTypeOf('string');
      expect(fetchMock).toHaveBeenCalledTimes(4); // zones, d1, kv, workers

      const second = await ctx.fetchEcosystemCached();
      expect(second).toBe(first); // identical cached object, no extra fetch
      expect(second.verifiedAt).toBe(first.verifiedAt);
      expect(fetchMock).toHaveBeenCalledTimes(4);

      vi.advanceTimersByTime(20_000); // TTL elapsed
      const third = await ctx.fetchEcosystemCached();
      expect(third).not.toBe(first);
      expect(fetchMock).toHaveBeenCalledTimes(8);
    });

    it('force=true bypasses the cache', async () => {
      const fetchMock = stubCfFetch();
      const ctx = createRouteContext(null);
      const first = await ctx.fetchEcosystemCached();
      expect(fetchMock).toHaveBeenCalledTimes(4);
      const forced = await ctx.fetchEcosystemCached(true);
      expect(forced).not.toBe(first);
      expect(fetchMock).toHaveBeenCalledTimes(8);
    });

    it('invalidateEcosystemCache makes the next fetch fresh, with a new verifiedAt', async () => {
      const fetchMock = stubCfFetch();
      const ctx = createRouteContext(null);

      const first = await ctx.fetchEcosystemCached();
      const cachedAgain = await ctx.fetchEcosystemCached();
      expect(cachedAgain).toBe(first);
      expect(cachedAgain.verifiedAt).toBe(first.verifiedAt);
      const callsAfterCache = fetchMock.mock.calls.length;

      ctx.invalidateEcosystemCache();
      vi.useFakeTimers();
      vi.advanceTimersByTime(1500); // ensure a different ISO timestamp
      const fresh = await ctx.fetchEcosystemCached();
      expect(fresh).not.toBe(first);
      expect(fresh.verifiedAt).not.toBe(first.verifiedAt);
      expect(fetchMock.mock.calls.length).toBe(callsAfterCache + 4);
    });
  });

  it('markets cache round-trips (null before set, same object after set)', () => {
    const ctx = createRouteContext(null);
    expect(ctx.getMarketsCache()).toBeNull();
    const cache = {
      quotes: { BTC: 65000, ETH: 3000, SOL: 150, XRP: 0.5, BNB: 600 },
      at: 123_456,
      source: 'unit',
    };
    ctx.setMarketsCache(cache);
    expect(ctx.getMarketsCache()).toBe(cache);
    ctx.setMarketsCache({ quotes: { BTC: 1, ETH: 1, SOL: 1, XRP: 1, BNB: 1 }, at: 999, source: 'next' });
    expect(ctx.getMarketsCache()!.at).toBe(999);
  });
});

/* ------------------------------------------------------------------ */
/* Cloudflare mapping helpers                                          */
/* ------------------------------------------------------------------ */

describe('isProbeOrDummyRecord', () => {
  it.each([
    ['probe record'],
    ['PENTEST scan'],
    ['exploit attempt'],
    ['validateAgent run'],
    ['verifyProbe entry'],
    ['user@example.com'],
    ['user@mailinator.com'],
    ['flood42@corp.example'],
    ['pb-demo lead'],
  ])('flags %s as a probe/dummy record', (value) => {
    expect(isProbeOrDummyRecord([value])).toBe(true);
  });

  it('flags a probe value anywhere in the fields list and ignores non-strings', () => {
    expect(
      isProbeOrDummyRecord([null, undefined, 123, 'Acme Corp', 'probe'] as unknown as Array<
        string | null | undefined
      >),
    ).toBe(true);
  });

  it('accepts normal business fields', () => {
    expect(isProbeOrDummyRecord([])).toBe(false);
    expect(
      isProbeOrDummyRecord([null, undefined, 123, ''] as unknown as Array<string | null | undefined>),
    ).toBe(false);
    expect(
      isProbeOrDummyRecord([
        'Acme Industrial',
        'ops@playbeat.digital',
        '+923001234567',
        'Karachi',
        'Industrial Automation',
      ]),
    ).toBe(false);
  });
});

describe('mapAgentStageToLeadStage', () => {
  it.each<[string | null | undefined, LeadStage]>([
    ['Deal Won', 'Won'],
    ['fully paid', 'Won'],
    ['payment pending', 'Proposal'],
    ['Quote Generated', 'Proposal'],
    ['proposal sent', 'Proposal'],
    ['qualified', 'Qualified'],
    ['Qualification', 'Qualified'],
    ['Contacted', 'Contacted'],
    ['outreach done', 'Contacted'],
    ['nurture sequence', 'Contacted'],
    ['lost', 'Lost'],
    ['rejected', 'Lost'],
    ['some unknown stage', 'New'],
    ['', 'New'],
    [null, 'New'],
    [undefined, 'New'],
  ])('maps %p to %s', (raw, expected) => {
    expect(mapAgentStageToLeadStage(raw)).toBe(expected);
  });
});

describe('stableNumericId', () => {
  it('passes through positive, safe, numeric ids', () => {
    expect(stableNumericId('PB-L-12345')).toBe(12345);
    expect(stableNumericId('123')).toBe(123);
  });

  it('falls back to the hash path when digits are zero or unsafe', () => {
    // 'PB-L-0' → digits '0' is not > 0
    const zeroish = stableNumericId('PB-L-0');
    expect(zeroish).toBeGreaterThanOrEqual(100000);
    expect(zeroish).toBeLessThanOrEqual(999999);
    // 20-digit number is not a safe integer
    const huge = stableNumericId('99999999999999999999');
    expect(huge).toBeGreaterThanOrEqual(100000);
    expect(huge).toBeLessThanOrEqual(999999);
  });

  it('hashes non-numeric ids deterministically into the 100000–999999 range', () => {
    const first = stableNumericId('lead-alpha-no-digits');
    const second = stableNumericId('lead-alpha-no-digits');
    expect(first).toBe(second);
    expect(first).toBeGreaterThanOrEqual(100000);
    expect(first).toBeLessThanOrEqual(999999);
    expect(Number.isInteger(first)).toBe(true);
  });

  it('produces different ids for different inputs (sanity)', () => {
    const a = stableNumericId('alpha');
    const b = stableNumericId('beta');
    // Not strictly guaranteed by the contract, but sha1-based ids differ in practice.
    expect(a === b).toBe(false);
  });
});

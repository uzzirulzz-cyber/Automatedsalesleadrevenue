// tests/salesagent/shared/env.ts — hermetic network stub, app bootstrap, and shared
// request/seed helpers (extracted verbatim from tests/salesagent/shared.ts).
import { afterAll, beforeAll, beforeEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { initSalesAgentTables, registerSalesAgentRoutes } from '../../../server/salesagent.ts';
import { FakeD1, Row, allRows } from './d1.ts';

export const ADMIN_TOKEN = 'test-admin-token';
export const auth = { Authorization: `Bearer ${ADMIN_TOKEN}` };
export const USDT_ADDRESS = 'TGTiqyvzVeJ2epbcugsY5o2YdbAX6k4M59'; // value from wrangler.toml
export const USDT_TRC20_CONTRACT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
export const SITE_URL = 'https://playbeat.digital';

export const nowIso = () => new Date().toISOString();
export const today = () => new Date().toISOString().slice(0, 10);

// ---------------------------------------------------------------------------
// Hermetic network stub: catalog (fails -> embedded fallback), storefront site
// check, TronGrid explorer, and Resend email provider.
// ---------------------------------------------------------------------------
type Remote = {
  catalog: 'ok' | 'fail';
  site: 'ok' | 'fail' | 'throw';
  solid: 'throw' | Row | null;
  fresh: Row | null;
  events: 'throw' | { data: Row[] } | null;
  resend: 'ok' | 'reject' | 'noid' | 'badjson' | 'throw';
};
export let remote: Remote;
export const resetRemote = () => {
  remote = { catalog: 'fail', site: 'ok', solid: null, fresh: null, events: null, resend: 'ok' };
};

export const REMOTE_CATALOG = [
  {
    sku: 'PB-REMOTE-SKU',
    name: 'Remote Build',
    category: 'Remote Cat',
    tier: 'Basic',
    outcome: 'A remote outcome that converts.',
    price: 900,
    floor: 500,
    delivery: '5 Days',
    support: '10d',
    license: 'Cloud',
  },
  {
    sku: 'PB-REMOTE-FREE',
    name: 'Free Thing',
    category: 'Remote Cat',
    tier: 'Basic',
    outcome: 'Free.',
    price: null,
    floor: null,
    delivery: '0 Days',
    support: 'none',
    license: 'n/a',
  },
  {
    sku: 'PB-REMOTE-CUSTOM',
    name: 'Custom Tier',
    category: 'Remote Cat',
    tier: 'Custom',
    outcome: 'Custom outcome.',
    price: 600,
    floor: 300,
    delivery: '3 Days',
    support: '5d',
    license: 'Cloud',
  },
];

export const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export let fetchCalls: string[] = [];
export const fetchImpl = async (url: any): Promise<Response> => {
  const u = String(url);
  fetchCalls.push(u);
  if (u.includes('raw.githubusercontent.com')) {
    if (remote.catalog === 'ok') return jsonResponse(REMOTE_CATALOG);
    return new Response('catalog unavailable', { status: 404 });
  }
  if (u === SITE_URL) {
    if (remote.site === 'throw') throw new Error('site unreachable');
    if (remote.site === 'fail') return new Response('down', { status: 503 });
    return new Response('ok', { status: 200 });
  }
  if (u.includes('api.trongrid.io/walletsolidity/gettransactioninfobyid')) {
    if (remote.solid === 'throw') throw new Error('explorer unreachable');
    return jsonResponse(remote.solid ?? {});
  }
  if (u.includes('api.trongrid.io/wallet/gettransactioninfobyid')) {
    return jsonResponse(remote.fresh ?? {});
  }
  if (u.includes('/v1/transactions/') && u.includes('/events')) {
    if (remote.events === 'throw') throw new Error('events unreachable');
    return jsonResponse(remote.events ?? { data: [] });
  }
  if (u.includes('api.resend.com/emails')) {
    if (remote.resend === 'throw') throw new Error('resend unreachable');
    if (remote.resend === 'reject') return jsonResponse({ message: 'forbidden' }, 403);
    if (remote.resend === 'badjson') return new Response('<html>oops', { status: 200 });
    if (remote.resend === 'noid') return jsonResponse({ something: 1 }, 200);
    return jsonResponse({ id: 're_provider_123' });
  }
  throw new Error(`unexpected fetch in test: ${u}`);
};

// ---------------------------------------------------------------------------
// App bootstrap: fresh express app per scenario (mirrors server/app.ts wiring:
// express() + express.json() + initSalesAgentTables + registerSalesAgentRoutes).
// ---------------------------------------------------------------------------
export function makeEnv(db: FakeD1, overrides: Row = {}): any {
  return {
    DB: db,
    ADMIN_TOKEN,
    USDT_ADDRESS,
    SITE_URL,
    DAILY_SALES_TARGET: '3',
    DAILY_REVENUE_TARGET: '1000',
    MONTHLY_REVENUE_TARGET: '30000',
    MONTHLY_TX_TARGET: '90',
    DAILY_OUTREACH_CAP: '40',
    DAILY_NEW_LEADS_TARGET: '10',
    SENDER_CHANNEL: 'resend', // set, but no RESEND_API_KEY -> manual send path
    SENDER_FROM: 'business@playbeat.digital',
    SENDER_NAME: 'PlayBeat Digital',
    SENDER_ADDRESS: 'PlayBeat Digital, Dubai, UAE',
    OWNER_EMAIL: 'admin@playbeat.digital',
    ...overrides,
  };
}

export async function freshApp(overrides: Row = {}) {
  const db = new FakeD1();
  const env = makeEnv(db, overrides);
  const app = express();
  app.use(express.json());
  await initSalesAgentTables(env);
  await registerSalesAgentRoutes(app, env);
  app.use(((err: any, _req: any, res: any, _next: any) => {
    res.status(500).json({ error: err?.message || 'stub error' });
  }) as any);
  return { app, db, env };
}

// ---- shared helpers ----
export async function createLead(app: any, overrides: Row = {}, bodyOverrides: Row = {}): Promise<string> {
  const body = {
    business: 'Acme Corp',
    industry: 'Real Estate',
    country: 'AE',
    website: 'https://acme.example',
    channel: 'email',
    email: 'boss@acme.example',
    decision_name: 'Sara Smith',
    decision_role: 'CEO',
    primary_sku: 'PB-SVC-BW-CORP',
    observation: 'Acme just launched a 400-unit project with no online listing portal at all.',
    source_urls: 'https://acme.example/press',
    expected_value: 5000,
    ...bodyOverrides,
    ...overrides,
  };
  const res = await request(app).post('/api/sales/leads').set(auth).send(body);
  if (res.status !== 200) throw new Error(`createLead failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.ids[0] as string;
}

export const scoreBody = (need: number, authority: number, budget: number, timing: number) => ({
  need: { points: need, evidence: 'https://example.com/need' },
  authority: { points: authority, evidence: 'https://example.com/authority' },
  budget: { points: budget, evidence: 'https://example.com/budget' },
  timing: { points: timing, evidence: 'https://example.com/timing' },
});
export const QUALIFIED = scoreBody(20, 15, 10, 20); // 65 -> Qualified

export async function scoreLead(app: any, leadId: string, body: Row = QUALIFIED) {
  const res = await request(app).post(`/api/sales/leads/${leadId}/score`).set(auth).send(body);
  if (res.status !== 200) throw new Error(`scoreLead failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

export async function issueQuote(app: any, leadId: string, body: Row) {
  return request(app)
    .post('/api/sales/quotes')
    .set(auth)
    .send({ lead_id: leadId, ...body });
}

export async function seedOutreachDraft(app: any, db: FakeD1): Promise<string> {
  const leadId = await createLead(app);
  await scoreLead(app, leadId);
  const res = await request(app).post('/api/sales/cycle/morning').set(auth);
  if (res.status !== 200) throw new Error(`seedOutreachDraft failed: ${res.status}`);
  const draft = allRows(db.outreach).find((o) => o.lead_id === leadId);
  if (!draft) throw new Error('no draft outreach created');
  return draft.id as string;
}

export const seedLeadRow = (db: FakeD1, id: string, overrides: Row = {}) => {
  db.leads.set(id, {
    id,
    business: 'Seeded Co',
    industry: null,
    country: null,
    website: null,
    channel: 'email',
    email: 'owner@seeded.example',
    decision_name: 'Seed Owner',
    decision_role: null,
    primary_sku: 'PB-SVC-BW-CORP',
    score: 70,
    score_detail: '{}',
    stage: 'Qualified',
    do_not_contact: 0,
    observation: 'A long enough verified observation about the seeded company needs.',
    observation_verified: 0,
    source_urls: 'https://seeded.example',
    expected_value: 3000,
    last_contacted: null,
    last_replied: null,
    next_follow_up: null,
    notes: null,
    created_at: nowIso(),
    ...overrides,
  });
};

export function setupSalesAgentGlobalFetch() {
  beforeAll(() => {
    vi.stubGlobal('fetch', (...args: any[]) => fetchImpl(...(args as [any])));
  });
  afterAll(() => vi.unstubAllGlobals());
  beforeEach(() => {
    resetRemote();
    fetchCalls = [];
  });
}

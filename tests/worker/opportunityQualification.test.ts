import { describe, expect, it, vi } from 'vitest';
vi.mock('cloudflare:node', () => ({
  httpServerHandler: () => ({ fetch: async () => new Response('stub') }),
}));
vi.mock('../../server.ts', () => ({
  getExpressApp: async () => ({ stubApp: true }),
  startLocalServer: async () => ({ stubApp: true }),
  PORT: 3000,
  isProd: false,
}));
const legacy = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../../server/worker/legacyReconcile.ts', () => ({ runLegacyReconciliation: legacy }));
import worker from '../../worker.ts';
import { applyMigrations, openSqliteDatabase } from '../../server/db/relational.ts';
import { createOrg } from '../../server/tenant/identity.ts';
import { ensureTenantState, tenantStateMeta } from '../../server/tenant/store.ts';
import { createDefaultState } from '../../server/db.ts';
import {
  intakeOpportunity,
  opportunityBoard,
  runOpportunityCycle,
} from '../../server/salesflow/opportunityStore.ts';
import { parseOpportunity } from '../../server/salesflow/opportunityRules.ts';
import { runScheduledOpportunityQualification } from '../../server/worker/opportunityQualification.ts';

describe('existing Worker schedule runs bounded internal opportunity screening only when explicitly enabled', () => {
  it('keeps staging disabled, processes default tenant once across overlapping hourly events and never touches deals or cash', async () => {
    const db = openSqliteDatabase(':memory:');
    await applyMigrations(db);
    const org = await createOrg(db, { name: 'Default test organization', slug: 'default' }),
      beta = await createOrg(db, { name: 'Other organization', slug: 'beta' });
    await ensureTenantState(db, org.id);
    await ensureTenantState(db, beta.id);
    const before = await tenantStateMeta(db, org.id),
      betaBefore = await tenantStateMeta(db, beta.id);
    const source = (id: string) =>
      parseOpportunity({
        platform: 'test',
        listingId: id,
        url: 'https://buyer.example/' + id,
        title: 'Actual-source-shaped fixture',
        kind: 'marketplace',
      });
    for (let i = 0; i < 20; i++) await intakeOpportunity(db, org.id, source('fixture-' + i));
    await intakeOpportunity(db, beta.id, source('other-tenant'));
    const env = {
      DB: db,
      ASSETS: { fetch: async () => new Response('unused') },
      OPPORTUNITY_QUALIFICATION_ENABLED: 'false',
    } as CloudflareWorkerEnvironment;
    const calls: Promise<unknown>[] = [];
    const ctx = {
      waitUntil: (p: Promise<unknown>) => {
        calls.push(p);
      },
    };
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      worker.scheduled({}, env, ctx);
      await Promise.all(calls.splice(0));
      const state = createDefaultState();
      expect((await opportunityBoard(db, org.id, state)).items.every((i) => i.stage === 'queued')).toBe(true);
      expect(legacy).toHaveBeenCalledTimes(1);
      const enabled = { ...env, OPPORTUNITY_QUALIFICATION_ENABLED: 'true' };
      worker.scheduled({}, enabled, ctx);
      worker.scheduled({}, enabled, ctx);
      await Promise.all(calls.splice(0));
      const board = await opportunityBoard(db, org.id, state);
      expect(board.lanes.map((l) => l.screened)).toEqual(Array(10).fill(2));
      expect(
        board.items.every((i) => i.stage === 'screened' && i.version === 2 && i.assessment?.ready === false),
      ).toBe(true);
      expect(board.report).toMatchObject({ screened: 20, submitted: [], won: [], settled: [] });
      expect((await opportunityBoard(db, beta.id, state)).items[0].stage).toBe('queued');
      expect(await tenantStateMeta(db, org.id)).toEqual(before);
      expect(await tenantStateMeta(db, beta.id)).toEqual(betaBefore);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(legacy).toHaveBeenCalledTimes(3);
      expect(
        info.mock.calls
          .filter((c) => c[0] === 'opportunity_qualification_completed')
          .reduce((sum, c) => sum + Number((c[1] as { screened: number }).screened), 0),
      ).toBe(20);
    } finally {
      fetchSpy.mockRestore();
      info.mockRestore();
    }
  });
  it('fails closed without binding or migration and rechecks a previously passing gate when evidence expires between hourly slots', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await runScheduledOpportunityQualification({
        OPPORTUNITY_QUALIFICATION_ENABLED: 'true',
      } as CloudflareWorkerEnvironment);
      expect(warn).toHaveBeenCalledWith('opportunity_qualification_unavailable: database binding missing');
      await runScheduledOpportunityQualification({
        OPPORTUNITY_QUALIFICATION_ENABLED: 'true',
        DB: {
          prepare: () => {
            throw new Error('missing table');
          },
        },
      } as unknown as CloudflareWorkerEnvironment);
      expect(warn).toHaveBeenCalledWith(
        'opportunity_qualification_failed: inspect queue migration readiness',
      );
      const db = openSqliteDatabase(':memory:'),
        org = (await db.prepare("SELECT id FROM orgs WHERE slug='default'").first<{ id: string }>())!;
      const input = parseOpportunity({
        platform: 'test',
        listingId: 'fresh-then-stale',
        url: 'https://buyer.example/fresh',
        title: 'Fresh fixture',
        kind: 'marketplace',
        listingOpen: true,
        account: 'Authorized test',
        fee: 0,
        feeUnit: 'Connects',
        personnel: 'Named member',
        channel: 'platform',
        owner: 'Named owner',
        deadline: '2027-01-01',
        gates: Array.from({ length: 9 }, () => ({
          status: 'pass',
          checkedAt: '2026-12-25T09:05:00Z',
          evidence: 'Test ref',
        })),
        scope: 'Scope',
        milestones: 'Milestones',
        proposedPrice: 'USD100 draft only',
        nextAction: 'Review',
        nextActionDate: '2026-12-25',
      });
      const row = await intakeOpportunity(db, org.id, input);
      // Existing records in this test may have today's cycle; the new record is unscreened.
      await runOpportunityCycle(db, org.id, 10, 10, new Date('2026-12-25T09:05:00Z'));
      let board = await opportunityBoard(db, org.id, createDefaultState(), new Date('2026-12-25T09:05:00Z'));
      expect(board.items.find((i) => i.id === row.item.id)?.assessment?.ready).toBe(true);
      await runOpportunityCycle(db, org.id, 10, 10, new Date('2026-12-25T10:00:00Z'));
      board = await opportunityBoard(db, org.id, createDefaultState(), new Date('2026-12-25T10:00:00Z'));
      expect(board.items.find((i) => i.id === row.item.id)?.assessment?.ready).toBe(false);
      expect(board.items.find((i) => i.id === row.item.id)?.assessment?.blocker).toContain(
        'Recheck evidence',
      );
    } finally {
      warn.mockRestore();
    }
  });
});

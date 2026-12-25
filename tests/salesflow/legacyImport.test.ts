import { describe, expect, it } from 'vitest';
import { reconcileLegacySalesLeads } from '../../server/salesflow/legacyImport.ts';
import { flow } from '../../server/salesflow/state.ts';
import { makeBase, makeEco, makeLead } from '../merge/helpers.ts';

function source() {
  const eco = makeEco();
  eco.d1Databases[0].name = 'playbeat-sales-agent';
  eco.crm.salesAgentSnapshotComplete = true;
  const one = {
    ...makeLead(1, 'Cloudflare D1 · playbeat-sales-agent'),
    externalId: 'PB-L-1',
    company: 'Legacy Co',
    email: 'No email on record',
    phone: 'Website',
    stage: 'Proposal' as const,
    createdAt: '2025-01-02',
  };
  eco.crm.leads = [
    one,
    { ...one, id: 2, externalId: 'PB-L-2' },
    { ...one, id: 3, externalId: 'PB-L-3', company: 'Opted Out Co', optOut: true },
  ];
  return eco;
}

describe('repeatable legacy reconciliation', () => {
  it('imports once, preserves dates, avoids duplicates, never grants consent or creates commercial events', () => {
    const eco = source();
    const state = makeBase({ leads: [] });
    const result = reconcileLegacySalesLeads(state, eco, '2026-12-25T00:00:00.000Z');
    expect(result).toMatchObject({ status: 'reconciled', imported: 1, duplicateCandidates: 1, skipped: 1 });
    expect(state.leads).toHaveLength(1);
    expect(state.leads[0]).toMatchObject({
      externalId: 'PB-L-1',
      createdAt: '2025-01-02',
      stage: 'New',
      consent: { status: 'unknown' },
      enriched: false,
      whatsappVerified: false,
      demo: false,
    });
    const store = flow(state);
    expect(store.flowDeals).toHaveLength(1);
    expect(store.flowDeals[0]).toMatchObject({ stage: 'prospecting', repId: 'legacy-sales-desk' });
    expect(store.funnelEvents).toEqual([]);
    expect(store.flowQuotes).toEqual([]);
    expect(store.flowPayments).toEqual([]);
    expect(store.outreachDrafts).toEqual([]);
    const saved = structuredClone(state);
    expect(reconcileLegacySalesLeads(state, eco)).toMatchObject({
      imported: 0,
      updated: 0,
      alreadyPresent: 1,
      duplicateCandidates: 1,
    });
    expect(state).toEqual(saved);
  });

  it('fills only a previously missing canonical contact and propagates source opt-out', () => {
    const state = makeBase({ leads: [] });
    const eco = source();
    reconcileLegacySalesLeads(state, eco);
    eco.crm.leads[0].email = 'office@legacy.example';
    expect(reconcileLegacySalesLeads(state, eco)).toMatchObject({ imported: 0, updated: 1 });
    expect(state.leads[0]).toMatchObject({
      email: 'office@legacy.example',
      consent: { status: 'unknown' },
      enriched: false,
    });
    eco.crm.leads[0].optOut = true;
    expect(reconcileLegacySalesLeads(state, eco)).toMatchObject({ updated: 1 });
    expect(state.leads[0]).toMatchObject({ optOut: true, consent: { status: 'denied' } });
  });

  it('does not perform a reconciliation with a partial source snapshot', () => {
    const eco = source();
    eco.crm.salesAgentSnapshotComplete = false;
    const state = makeBase({ leads: [] });
    const before = structuredClone(state);
    expect(reconcileLegacySalesLeads(state, eco).status).toBe('unavailable');
    expect(state).toEqual(before);
  });
});

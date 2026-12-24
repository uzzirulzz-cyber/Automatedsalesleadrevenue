// tests/salesflow/assignment.test.ts — visible, deterministic assignment rules.
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_REP_CAP,
  autoAssign,
  describeAssignmentRules,
  repLoads,
} from '../../server/salesflow/assignment.ts';
import { upsertRep } from '../../server/salesflow/index.ts';
import { freshState, seedLead, seedRep } from './helpers.ts';

describe('assignment rules', () => {
  it('reports per-rep load, eligibility and the unassigned pool', () => {
    const state = freshState();
    const rep = seedRep(state, 'rep-a', 'Ada');
    upsertRep(state, { id: 'rep-b', name: 'Bo' }, 'Ops');
    upsertRep(state, { id: 'rep-c', name: 'Cy', active: false }, 'Ops');
    const owned = seedLead(state, { company: 'Owned Co' });
    const free = seedLead(state, { company: 'Free Co' });
    owned.deal.repId = rep.id;
    owned.deal.nextAction = { text: 'Call back', dueAt: '2020-01-01' };

    const rules = describeAssignmentRules(state, '2026-06-01T00:00:00.000Z');
    expect(rules.strategy).toBe('least-loaded-round-robin');
    expect(rules.repCap).toBe(DEFAULT_REP_CAP);
    expect(rules.tieBreaker).toMatch(/lowest rep id/);
    expect(rules.eligibility.join(' ')).toMatch(/active === true/);
    expect(rules.loads.find((load) => load.repId === 'rep-a')).toMatchObject({ openDeals: 1, overdue: 1 });
    expect(rules.loads.find((load) => load.repId === 'rep-b')).toMatchObject({
      openDeals: 0,
      remainingCapacity: DEFAULT_REP_CAP,
    });
    expect(rules.loads.find((load) => load.repId === 'rep-c')?.active).toBe(false);
    expect(free.deal.repId).toBeUndefined();
  });

  it('sends work to the least loaded active rep and records why', () => {
    const state = freshState();
    seedRep(state, 'rep-busy', 'Busy');
    upsertRep(state, { id: 'rep-idle', name: 'Idle' }, 'Ops');
    const first = seedLead(state, { company: 'One Co' });
    const second = seedLead(state, { company: 'Two Co' });
    first.deal.repId = 'rep-busy';

    const result = autoAssign(state, second.deal.id, 'Router');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rep.id).toBe('rep-idle');
    expect(result.reassigned).toBe(true);
    expect(result.reason).toMatch(/least-loaded-round-robin/i);
    expect(second.deal.repId).toBe('rep-idle');
    expect(second.deal.nextAction?.text).toMatch(/first touch/i);
    expect(second.deal.activities.at(-1)?.kind).toBe('assigned_auto');
    expect(state.leads.find((lead) => lead.id === second.lead.id)?.repId).toBe('rep-idle');
  });

  it('never moves a deal that already has an owner', () => {
    const state = freshState();
    seedRep(state, 'rep-x', 'Xena');
    upsertRep(state, { id: 'rep-y', name: 'Yusuf' }, 'Ops');
    const lead = seedLead(state, { company: 'Held Co' });
    lead.deal.repId = 'rep-x';

    const result = autoAssign(state, lead.deal.id, 'Router');
    expect(result.ok && result.reassigned).toBe(false);
    expect(result.ok ? result.reason : '').toMatch(/does not move owned deals/);
    expect(result.ok ? result.load?.repId : null).toBe('rep-x');
    expect(lead.deal.repId).toBe('rep-x');
  });

  it('fails closed on unknown deals, unknown owners and no eligible reps', () => {
    const state = freshState();
    upsertRep(state, { id: 'rep-off', name: 'Away', active: false }, 'Ops');
    const lead = seedLead(state, { company: 'Homeless Co' });

    expect(autoAssign(state, lead.deal.id)).toMatchObject({ ok: false, error: /No eligible rep/ });
    expect(autoAssign(state, 999).ok).toBe(false);

    lead.deal.repId = 'rep-missing';
    expect(autoAssign(state, lead.deal.id)).toMatchObject({ ok: false, error: /unknown rep/ });
  });

  it('respects the per-rep open-deal cap', () => {
    const state = freshState();
    seedRep(state, 'rep-full', 'Full');
    for (let index = 0; index < DEFAULT_REP_CAP; index += 1) {
      seedLead(state, { company: `Loaded ${index}` }).deal.repId = 'rep-full';
    }
    const extra = seedLead(state, { company: 'Spare Co' });

    expect(repLoads(state).find((load) => load.repId === 'rep-full')?.remainingCapacity).toBe(0);
    expect(autoAssign(state, extra.deal.id)).toMatchObject({ ok: false, error: /cap or inactive/ });
  });
});

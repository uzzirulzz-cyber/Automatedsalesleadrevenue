// server/salesflow/assignment.ts — visible, deterministic lead assignment rules.
// Operators can read exactly why a lead went to a rep; assignment never depends on
// hidden state.

import { appendAudit } from '../db.ts';
import type { EcosystemState, FlowDeal, SalesRep } from '../../src/types.ts';
import { logActivity } from './intake.ts';
import { findDeal } from './lookup.ts';
import { flow } from './state.ts';

export const ASSIGNMENT_STRATEGY = 'least-loaded-round-robin' as const;
export const DEFAULT_REP_CAP = 25;

export interface RepLoad {
  repId: string;
  name: string;
  active: boolean;
  openDeals: number;
  overdue: number;
  remainingCapacity: number;
}

export interface AssignmentRules {
  strategy: typeof ASSIGNMENT_STRATEGY;
  tieBreaker: string;
  repCap: number;
  eligibility: string[];
  loads: RepLoad[];
  unassigned: number;
  note: string;
}

const OPEN_STAGES = new Set(['prospecting', 'qualified', 'quoted', 'awaiting_payment']);

export function repLoads(state: EcosystemState, now = new Date().toISOString()): RepLoad[] {
  const store = flow(state);
  const today = now.slice(0, 10);
  return store.reps.map((rep) => {
    const deals = store.flowDeals.filter((deal) => deal.repId === rep.id);
    return {
      repId: rep.id,
      name: rep.name,
      active: rep.active,
      openDeals: deals.filter((deal) => OPEN_STAGES.has(deal.stage)).length,
      overdue: deals.filter(
        (deal) => OPEN_STAGES.has(deal.stage) && deal.nextAction?.dueAt && deal.nextAction.dueAt < today,
      ).length,
      remainingCapacity: Math.max(
        0,
        DEFAULT_REP_CAP - deals.filter((deal) => OPEN_STAGES.has(deal.stage)).length,
      ),
    };
  });
}

export function describeAssignmentRules(state: EcosystemState, now?: string): AssignmentRules {
  const loads = repLoads(state, now);
  const store = flow(state);
  return {
    strategy: ASSIGNMENT_STRATEGY,
    tieBreaker: 'lowest rep id (stable order) when open-deal counts are equal',
    repCap: DEFAULT_REP_CAP,
    eligibility: [
      'rep.active === true',
      `open deals (prospecting → awaiting_payment) below the cap of ${DEFAULT_REP_CAP}`,
      'a deal already carrying a rep is never silently reassigned',
    ],
    loads,
    unassigned: store.flowDeals.filter((deal) => OPEN_STAGES.has(deal.stage) && !deal.repId).length,
    note: 'Assignment is advisory: an admin or manager can always override the chosen rep.',
  };
}

export type AssignResult =
  | { ok: true; deal: FlowDeal; rep: SalesRep; load: RepLoad | null; reason: string; reassigned: boolean }
  | { ok: false; error: string };

export function autoAssign(state: EcosystemState, dealId: number, actor = 'PlayBeat Admin'): AssignResult {
  const deal = findDeal(state, dealId);
  if (!deal) return { ok: false, error: 'Deal not found.' };

  // An owned deal is never silently moved: manual reassignment stays explicit.
  if (deal.repId) {
    const current = flow(state).reps.find((row) => row.id === deal.repId);
    const load = repLoads(state).find((row) => row.repId === deal.repId) ?? null;
    if (!current) return { ok: false, error: `Deal is assigned to unknown rep ${deal.repId}.` };
    return {
      ok: true,
      deal,
      rep: current,
      load,
      reason: `Already owned by ${current.name}; auto-assignment does not move owned deals.`,
      reassigned: false,
    };
  }

  const rules = describeAssignmentRules(state, deal.lastActivityAt);
  const candidates = rules.loads.filter((load) => load.active && load.remainingCapacity > 0);
  if (!candidates.length) {
    return {
      ok: false,
      error: `No eligible rep: every active rep is at the ${DEFAULT_REP_CAP}-deal cap or inactive.`,
    };
  }
  const chosen = [...candidates].sort(
    (a, b) => a.openDeals - b.openDeals || a.repId.localeCompare(b.repId),
  )[0];
  const rep = flow(state).reps.find((row) => row.id === chosen.repId)!;

  deal.repId = rep.id;
  const lead = state.leads.find((row) => row.id === deal.leadId);
  if (lead) lead.repId = rep.id;
  if (!deal.nextAction) {
    deal.nextAction = {
      text: `First touch by ${rep.name}`,
      dueAt: new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10),
    };
  }
  const reason = `${ASSIGNMENT_STRATEGY}: ${chosen.name} has ${chosen.openDeals} open deal(s), the lowest of ${candidates.length} eligible rep(s)`;
  logActivity(state, deal, 'assigned_auto', reason, actor);
  appendAudit(state, actor, `Deal #${deal.id} auto-assigned to ${rep.name}`);
  return { ok: true, deal, rep, load: chosen, reason, reassigned: true };
}

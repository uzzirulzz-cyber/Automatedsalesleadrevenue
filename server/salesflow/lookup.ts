// server/salesflow/lookup.ts — shared resolvers across the workflow modules.

import type { EcosystemState, FlowDeal, FlowPayment, FlowQuote, Lead, SalesRep } from '../../src/types.ts';
import { flow } from './state.ts';

export function findLead(state: EcosystemState, id: number): Lead | undefined {
  return state.leads.find((lead) => lead.id === id);
}

export function findDeal(state: EcosystemState, id: number): FlowDeal | undefined {
  return flow(state).flowDeals.find((deal) => deal.id === id);
}

export function findDealByLead(state: EcosystemState, leadId: number): FlowDeal | undefined {
  return flow(state).flowDeals.find((deal) => deal.leadId === leadId);
}

export function findRep(state: EcosystemState, id: string): SalesRep | undefined {
  return flow(state).reps.find((rep) => rep.id === id);
}

export function repName(state: EcosystemState, repId?: string): string {
  if (!repId) return 'Unassigned';
  return flow(state).reps.find((rep) => rep.id === repId)?.name || `Unknown rep (${repId})`;
}

export function findQuote(state: EcosystemState, id: number): FlowQuote | undefined {
  return flow(state).flowQuotes.find((quote) => quote.id === id);
}

export function findPayment(state: EcosystemState, id: number): FlowPayment | undefined {
  return flow(state).flowPayments.find((payment) => payment.id === id);
}

/** Deal rows joined to their lead, limited to open (not closed) deals. */
export function openDeals(state: EcosystemState): FlowDeal[] {
  return flow(state).flowDeals.filter((deal) => deal.stage !== 'closed_won' && deal.stage !== 'closed_lost');
}

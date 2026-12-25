import type { CrmPipelineCard, EcosystemState, Lead } from '../types.ts';

const LEGACY_SOURCE = 'Cloudflare D1 · playbeat-sales-agent';

/** Read from the same tenant-scoped persisted workflow deals as Revenue Flow, never the raw snapshot.
 * Never infer a deal, payment, stage, consent or buyer acceptance from a source/contact record.
 */
export function buildCrmPipeline(state: EcosystemState): CrmPipelineCard[] {
  const leadsById = new Map(state.leads.map((lead) => [lead.id, lead]));
  return (state.flowDeals || [])
    .filter((deal) => !deal.demo)
    .map((deal) => {
      const lead = leadsById.get(deal.leadId);
      return {
        dealId: deal.id,
        leadId: deal.leadId,
        name: lead?.name || `Lead #${deal.leadId}`,
        company: lead?.company || '—',
        stage: deal.stage,
        source: deal.source,
        currency: deal.currency,
        pipelineValue: deal.pipelineValue,
        score: lead?.score,
        leadMissing: !lead,
      };
    });
}

/** Deal-stage buckets mirror the open-stage rule in server/salesflow/revenue.ts. */
export function summarizeCrmPipeline(cards: CrmPipelineCard[]) {
  const open = cards.filter((card) => card.stage !== 'closed_won' && card.stage !== 'closed_lost');
  const won = cards.filter((card) => card.stage === 'closed_won');
  return {
    count: cards.length,
    openCount: open.length,
    open: sumPipelineByCurrency(open),
    won: sumPipelineByCurrency(won),
  };
}

export function sumPipelineByCurrency(cards: CrmPipelineCard[]) {
  const buckets = new Map<string, number>();
  for (const card of cards) {
    buckets.set(card.currency, (buckets.get(card.currency) || 0) + card.pipelineValue);
  }
  return [...buckets]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, amount]) => ({
      currency,
      amount: Math.round(amount * 100) / 100,
    }));
}

/** Group only historical agent rows by its existing duplicate-candidate company key.
 * Every original record remains accessible. Do not group unrelated or demo leads.
 */
export function groupCrmSourceRows(leads: Lead[]): Lead[][] {
  const groups: Lead[][] = [];
  const legacyByCompany = new Map<string, Lead[]>();
  for (const lead of leads) {
    const key =
      lead.source === LEGACY_SOURCE && !lead.demo ? lead.company.toLowerCase().replace(/[^a-z0-9]/g, '') : '';
    const prior = key ? legacyByCompany.get(key) : undefined;
    if (prior) {
      prior.push(lead);
      continue;
    }
    const group = [lead];
    groups.push(group);
    if (key) legacyByCompany.set(key, group);
  }
  return groups;
}

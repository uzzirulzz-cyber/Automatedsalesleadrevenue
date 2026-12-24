// server/salesflow/demo.ts — synthetic demo data for the lead-to-revenue flow.
// Every row is labelled demo:true so reports can show or exclude it, and the
// addresses use the reserved .test TLD so nothing can be contacted for real.

import type { EcosystemState } from '../../src/types.ts';
import { captureLead } from './intake.ts';
import { approveQuote, createQuote, sendQuote } from './quotes.ts';
import { recordPayment } from './payments.ts';
import { assignDeal, upsertRep } from './workflow.ts';

const SOURCES = ['website-form', 'referral', 'demo_request', 'webinar', 'import'] as const;
const VERTICALS = ['Technology', 'Logistics', 'Retail', 'Healthcare', 'Fintech'] as const;
const COUNTRIES = [
  'Indonesia',
  'Malaysia',
  'United Arab Emirates',
  'United States',
  'United Kingdom',
] as const;

export interface DemoSeedOptions {
  reps?: number;
  leadsPerRep?: number;
  includePayment?: boolean;
  currency?: string;
}

export interface DemoSeedResult {
  reps: string[];
  leads: number;
  duplicates: number;
  deals: number;
  quotes: number;
  payments: number;
  demo: true;
}

export function seedDemoPipeline(state: EcosystemState, options: DemoSeedOptions = {}): DemoSeedResult {
  const repCount = Math.max(1, Math.min(10, Math.round(options.reps ?? 2)));
  const perRep = Math.max(1, Math.min(25, Math.round(options.leadsPerRep ?? 3)));
  const currency = (options.currency || 'USD').toUpperCase();

  const reps: string[] = [];
  for (let i = 1; i <= repCount; i += 1) {
    const id = `rep-demo-${String(i).padStart(2, '0')}`;
    if (!state.reps?.some((rep) => rep.id === id)) {
      upsertRep(
        state,
        { id, name: `Demo Rep ${i}`, region: 'APAC', email: `rep${i}@example.test`, demo: true },
        'Demo Seeder',
      );
    }
    reps.push(id);
  }

  let leads = 0;
  let duplicates = 0;
  let deals = 0;
  let quotes = 0;
  let payments = 0;

  for (const repId of reps) {
    for (let i = 1; i <= perRep; i += 1) {
      const index = reps.indexOf(repId) * perRep + i;
      const source = SOURCES[index % SOURCES.length];
      const captured = captureLead(
        state,
        {
          name: `Synthetic Contact ${String(index).padStart(2, '0')}`,
          company: `Synthetic Studio ${String(index).padStart(2, '0')}`,
          email: `synthetic-${String(index).padStart(2, '0')}@example.test`,
          phone: `+1555000${String(1000 + index)}`,
          country: COUNTRIES[index % COUNTRIES.length],
          industry: VERTICALS[index % VERTICALS.length],
          website: `synthetic-${String(index).padStart(2, '0')}.example.test`,
          source,
          utm: {
            source,
            medium: source === 'website-form' ? 'organic' : 'campaign',
            campaign: `demo-launch-${source}`,
            content: `slot-${(index % 3) + 1}`,
          },
          consent: { status: 'granted', at: new Date().toISOString(), evidence: 'synthetic-demo-consent' },
          notes:
            'Synthetic demo record generated for workflow verification. No real company, contact or consent event is represented here.',
          dealValue: 1200 + index * 350,
          currency,
          repId,
          demo: true,
        },
        'Demo Seeder',
      );
      if (!captured.ok) continue;
      if (captured.outcome === 'created') leads += 1;
      else duplicates += 1;
      deals += 1;
      assignDeal(state, captured.deal.id, repId, 'Demo Seeder');
    }
  }

  if (options.includePayment !== false) {
    const target = (state.flowDeals || [])
      .filter((deal) => deal.demo && deal.stage === 'prospecting')
      .slice(0, 1);
    for (const deal of target) {
      const created = createQuote(
        state,
        {
          dealId: deal.id,
          currency,
          items: [{ label: 'Demo website build', sku: 'PB-SVC-BW-CORP', qty: 1, unitPrice: 2400 }],
          discountPct: 10,
          dueAt: new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10),
          validUntil: new Date(Date.now() + 21 * 86_400_000).toISOString().slice(0, 10),
        },
        'Demo Seeder',
      );
      if (!created.ok) continue;
      quotes += 1;
      approveQuote(state, created.quote.id, {
        approvalRef: 'DEMO-APPROVAL-1',
        approvedBy: 'Demo Owner',
        note: 'synthetic',
      });
      sendQuote(state, created.quote.id, 'Demo Owner');
      const paid = recordPayment(
        state,
        {
          dealId: deal.id,
          quoteId: created.quote.id,
          amount: created.quote.total,
          currency,
          provider: 'demo',
          demo: true,
          externalId: `demo-payment-${created.quote.reference}`,
        },
        'Demo Seeder',
      );
      if (paid.ok) payments += 1;
    }
  }

  return { reps, leads, duplicates, deals, quotes, payments, demo: true };
}

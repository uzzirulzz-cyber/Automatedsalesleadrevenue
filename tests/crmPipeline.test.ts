import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Lead } from '../src/types.ts';
import { buildCrmPipeline, groupCrmSourceRows, summarizeCrmPipeline } from '../src/lib/crmPipeline.ts';
import { CrmCustomersBoard, CrmCustomersView } from '../src/components/views/CrmCustomersView.tsx';
import { parseLeadDealValue } from '../src/lib/leadEdit.ts';
import { captureLead } from '../server/salesflow/intake.ts';
import { reconcileLegacySalesLeads } from '../server/salesflow/legacyImport.ts';
import { mergeCloudflareIntoState } from '../server/routes/mergeState.ts';
import { revenueSummary } from '../server/salesflow/revenue.ts';
import { makeBase, makeEco, makeLead } from './merge/helpers.ts';

const SOURCE = 'Cloudflare D1 · playbeat-sales-agent';

function fixture() {
  const eco = makeEco();
  eco.d1Databases[0].name = 'playbeat-sales-agent';
  eco.crm.salesAgentSnapshotComplete = true;
  // Synthetic fixture reproducing the observed raw/canonical counts and aggregate values.
  const repeated = [
    ['Aspire Leadership', 1400],
    ['Gravity RE', 3750],
    ['GSL', 3600],
    ['Bluebell Shipping', 1550],
    ['Jupiter Clinics', 8450],
  ] as const;
  const unique = [
    ...repeated,
    ...Array.from({ length: 21 }, (_, i) => [`Other company ${i + 1}`, i === 20 ? 5990 : 4500] as const),
  ];
  const rows: Lead[] = unique.map(([company, dealValue], i) => ({
    ...makeLead(i + 100, SOURCE),
    company,
    dealValue,
    externalId: `PB-L-${i + 1}`,
    createdAt: '2026-11-20',
    email: '',
    phone: '',
    stage: 'Contacted',
  }));
  repeated.forEach(([company], i) => {
    rows.push({
      ...rows[i],
      id: 500 + i,
      company,
      externalId: `PB-L-${i + 101}`,
      createdAt: '2026-11-21',
    });
  });
  eco.crm.leads = rows;
  const base = makeBase({ leads: [] });
  const result = reconcileLegacySalesLeads(base, eco, '2026-12-25T00:00:00.000Z');
  return { eco, base, result };
}

describe('CRM pipeline read projection', () => {
  it('uses the same persisted deals as Revenue Flow and retains every raw row without writing', () => {
    const { eco, base, result } = fixture();
    expect(result).toMatchObject({ imported: 26, duplicateCandidates: 5 });
    const before = structuredClone({ base, eco });
    expect(eco.crm.leads.reduce((total, lead) => total + lead.dealValue, 0)).toBe(133490);
    // The legacy /api/state response is independent from the canonical tenant document.
    const hydrated = mergeCloudflareIntoState(makeBase({ leads: [] }), eco);
    expect(hydrated.leads).toHaveLength(31);
    const cards = buildCrmPipeline(base);
    expect(cards).toHaveLength(26);
    expect(cards.every((card) => card.stage === 'prospecting' && !card.leadMissing)).toBe(true);
    expect(new Set(cards.map((card) => card.company)).size).toBe(26);
    expect(summarizeCrmPipeline(cards)).toMatchObject({
      count: 26,
      openCount: 26,
      open: [{ currency: 'USD', amount: 114740 }],
      won: [],
    });
    expect(revenueSummary(base, { includeDemo: false }).perCurrency).toMatchObject([
      { currency: 'USD', pipelineValue: 114740, closedWonValue: 0, collectedRevenue: 0 },
    ]);
    expect(groupCrmSourceRows(hydrated.leads)).toHaveLength(26);
    expect(groupCrmSourceRows(hydrated.leads).flat()).toHaveLength(31);
    expect({ base, eco }).toEqual(before);
  });

  it('renders the actual CRM entry component with canonical count/value and grouped source rows', () => {
    const { eco, base } = fixture();
    const html = renderToStaticMarkup(
      createElement(CrmCustomersBoard, {
        state: mergeCloudflareIntoState(makeBase({ leads: [] }), eco),
        cards: buildCrmPipeline(base),
        onRefresh: vi.fn(),
        onAddLead: vi.fn(),
        onEditLead: vi.fn(),
        onStageChange: vi.fn(),
        onOpenSalesWorker: vi.fn(),
      }),
    );
    expect(html).toContain('USD 114,740');
    expect(html).not.toContain('133,490');
    expect(html).toContain('Open pipeline estimate');
    expect(html).toContain('Closed won value (not collections)');
    expect(html).toContain('Actual receipts are reported separately');
    expect(html.match(/data-deal-id=/g)).toHaveLength(26);
    expect(html).toContain('31 rows');
    expect(html).toContain('5 duplicate candidates grouped');
  });

  it('does not report raw counts or invented zero while canonical data is unavailable', () => {
    const { eco } = fixture();
    const source = mergeCloudflareIntoState(makeBase({ leads: [] }), eco);
    const html = renderToStaticMarkup(
      createElement(CrmCustomersView, {
        state: source,
        onAddLead: vi.fn(),
        onEditLead: vi.fn(),
        onStageChange: vi.fn(),
        onOpenSalesWorker: vi.fn(),
      }),
    );
    expect(html).toContain('Loading canonical workflow deals');
    expect(html).not.toContain('Open pipeline estimate');
    expect(html).not.toContain('133,490');
    const unavailable = renderToStaticMarkup(
      createElement(CrmCustomersBoard, {
        state: source,
        cards: null,
        loadError: 'Request failed',
        onRefresh: vi.fn(),
        onAddLead: vi.fn(),
        onEditLead: vi.fn(),
        onStageChange: vi.fn(),
        onOpenSalesWorker: vi.fn(),
      }),
    );
    expect(unavailable).toContain('Request failed');
    expect(unavailable).not.toContain('Open pipeline estimate');
  });

  it('preserves independent manual contacts and groups only non-demo legacy company candidates', () => {
    const contact = { ...makeLead(1, SOURCE), company: 'A & Co' };
    const duplicate = { ...contact, id: 2, company: 'a-co' };
    const manual = { ...duplicate, id: 3, source: 'Manual' };
    const demo = { ...duplicate, id: 4, demo: true };
    const blank = { ...duplicate, id: 5, company: '' };
    expect(groupCrmSourceRows([contact, duplicate, manual, demo, blank])).toEqual([
      [contact, duplicate],
      [manual],
      [demo],
      [blank],
    ]);
  });

  it('captures a native unpriced buyer request at zero without inflating the canonical estimate', () => {
    const { base, eco } = fixture();
    for (const value of ['0', '', '0.00']) expect(parseLeadDealValue(value)).toBe(0);
    expect(parseLeadDealValue('125.50')).toBe(125.5);
    for (const value of ['-1', 'abc', 'Infinity', '1000000000001']) {
      expect(() => parseLeadDealValue(value)).toThrow();
    }
    const captured = captureLead(base, {
      company: 'Native unpriced buyer request',
      name: 'Public buyer request',
      source: 'Public RFP',
      dealValue: parseLeadDealValue('0'),
      demo: false,
    });
    expect(captured.ok).toBe(true);
    if (!captured.ok) throw new Error(captured.error);
    expect(captured.lead.dealValue).toBe(0);
    expect(captured.lead.consent?.status).toBe('unknown');
    expect(captured.deal.pipelineValue).toBe(0);
    const sourceState = mergeCloudflareIntoState(makeBase({ leads: [] }), eco);
    expect(sourceState.leads).toHaveLength(31);
    const cards = buildCrmPipeline(base);
    expect(cards).toHaveLength(27);
    expect(summarizeCrmPipeline(cards).open).toEqual([{ currency: 'USD', amount: 114740 }]);
    expect(revenueSummary(base, { includeDemo: false }).perCurrency[0].pipelineValue).toBe(114740);
  });

  it('uses canonical deal amounts, omits demos, retains missing-contact deal totals and separates currencies', () => {
    const { base } = fixture();
    const original = base.flowDeals![0];
    base.flowDeals = [
      { ...original, stage: 'closed_won', pipelineValue: 120, currency: 'USD' },
      { ...original, id: original.id + 1000, leadId: -1, pipelineValue: 50, currency: 'EUR' },
      { ...original, id: original.id + 2000, demo: true, pipelineValue: 999 },
      { ...original, id: original.id + 3000, stage: 'closed_lost', pipelineValue: 250 },
    ];
    const cards = buildCrmPipeline(base);
    expect(cards).toHaveLength(3);
    expect(cards[1]).toMatchObject({ name: 'Lead #-1', leadMissing: true });
    expect(summarizeCrmPipeline(cards)).toEqual({
      count: 3,
      openCount: 1,
      open: [{ currency: 'EUR', amount: 50 }],
      won: [{ currency: 'USD', amount: 120 }],
    });
  });
});

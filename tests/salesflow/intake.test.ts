// tests/salesflow/intake.test.ts — capture, dedupe, consent and explainable scoring.
import { describe, expect, it } from 'vitest';
import {
  captureLead,
  dedupeKeyFor,
  flow,
  importLeads,
  recordOptOut,
  scoreLeadRules,
} from '../../server/salesflow/index.ts';
import { freshState, seedLead } from './helpers.ts';

describe('salesflow intake capture', () => {
  it('creates a lead, an open deal and an aggregate funnel event', () => {
    const state = freshState();
    const { lead, deal, score, warnings } = seedLead(state);

    expect(state.leads).toHaveLength(1);
    expect(lead.dedupeKey).toBe('email:rina@acmelogistics.example');
    expect(lead.source).toBe('referral');
    expect(lead.utm?.campaign).toBe('q1-push');
    expect(lead.consent?.status).toBe('granted');
    expect(deal.stage).toBe('prospecting');
    expect(deal.pipelineValue).toBe(4000);
    expect(deal.currency).toBe('USD');
    expect(lead.dealId).toBe(deal.id);
    expect(score.total).toBeGreaterThan(50);
    expect(warnings).toEqual([]);
    expect(flow(state).funnelEvents).toEqual([
      expect.objectContaining({ event: 'lead_submitted', source: 'referral', currency: 'USD' }),
    ]);
  });

  it('warns instead of silently allowing outreach when consent is unknown', () => {
    const state = freshState();
    const { warnings, lead } = seedLead(state, { consentStatus: 'unknown', company: 'Consent Unknown Co' });

    expect(lead.consent?.status).toBe('unknown');
    expect(warnings.join(' ')).toMatch(/consent/i);
  });

  it('rejects malformed emails and anonymous rows', () => {
    const state = freshState();

    expect(captureLead(state, { email: 'not-an-email', company: 'X' }).ok).toBe(false);
    expect(captureLead(state, { notes: 'no identity at all' })).toEqual({
      ok: false,
      error: 'Intake needs an email address or a company name.',
    });
    expect(captureLead(state, 'nope')).toEqual({ ok: false, error: 'Intake body must be a JSON object.' });
  });

  it('merges repeat submissions and keeps first-touch source and UTM', () => {
    const state = freshState();
    const first = seedLead(state, {
      company: 'Touch Studio',
      source: 'referral',
      utm: { source: 'referral', campaign: 'q1-push' },
    });

    const second = captureLead(
      state,
      {
        email: 'rina@touchstudio.example',
        company: 'Touch Studio Renamed',
        source: 'purchased_list',
        utm: { source: 'purchased_list', campaign: 'q3-buy' },
        notes: 'Follow-up form submission from the pricing page.',
      },
      'Website Form',
    );

    expect(second.ok && second.outcome).toBe('duplicate');
    expect(state.leads).toHaveLength(1);
    if (!second.ok) return;
    expect(second.lead.source).toBe('referral');
    expect(second.lead.utm?.campaign).toBe('q1-push');
    expect(second.lead.notes).toContain('pricing page');
    expect(second.firstTouchPreserved).toBe(true);
    expect(flow(state).funnelEvents.filter((event) => event.event === 'lead_deduped')).toHaveLength(1);
    expect(first.deal.id).toBe(second.deal.id);
  });

  it('derives stable dedupe keys for email-less imports', () => {
    expect(dedupeKeyFor({ company: 'Nusa Retail', website: 'https://www.nusaretail.example/pricing' })).toBe(
      'company:nusa-retail|domain:nusaretail.example',
    );
    expect(dedupeKeyFor({ email: 'A.B@Example.TEST' })).toBe('email:a.b@example.test');
    expect(dedupeKeyFor({})).toBe('');
  });

  it('applies explainable rule scoring and gates opted-out contacts to zero', () => {
    const hot = scoreLeadRules({
      company: 'Nusa Freight',
      email: 'ops@nusafreight.example',
      website: 'https://nusafreight.example',
      phone: '+62812345678',
      industry: 'Logistics',
      source: 'demo_request',
      consent: { status: 'granted' },
      dealValue: 9000,
      notes:
        'Asked for a walkthrough of the dispatch rebuild and shared their fleet size and current pain points.',
      utm: { source: 'demo_request', medium: 'cpc', campaign: 'freight-q1' },
    });
    const cold = scoreLeadRules({ company: 'x', email: 'someone@gmail.com', source: 'cold_scrape' });
    const optedOut = scoreLeadRules({
      company: 'Nusa Freight',
      email: 'ops@nusafreight.example',
      optOut: true,
    });

    expect(hot.tier).toBe('hot');
    expect(cold.total).toBeLessThan(hot.total);
    expect(cold.tier).toBe('cold');
    expect(optedOut.total).toBe(0);
    expect(optedOut.signals[0].code).toBe('contact_gate');
    // Every point is attributable: signal points sum to the total and each carries a reason.
    expect(hot.signals.reduce((sum, signal) => sum + signal.points, 0)).toBe(hot.total);
    expect(hot.signals.every((signal) => signal.reason.length > 0)).toBe(true);
    expect(hot.signals.find((signal) => signal.code === 'business_email_domain')?.points).toBe(14);
    expect(cold.signals.find((signal) => signal.code === 'business_email_domain')?.points).toBe(0);
  });

  it('records consent withdrawal through opt-out and blocks pending drafts', () => {
    const state = freshState();
    const { lead, deal } = seedLead(state, { company: 'Opt Out Works' });
    state.outreachDrafts = [
      {
        id: 1,
        leadId: lead.id,
        kind: 'first',
        channel: 'email',
        subject: 'hello',
        body: 'draft',
        status: 'draft',
        aiGenerated: false,
        createdBy: 'Test Rep',
        createdAt: '2026-01-06T00:00:00.000Z',
        demo: false,
      },
    ];

    expect(recordOptOut(state, lead.id, 'replied STOP', 'Test Operator').ok).toBe(true);
    expect(lead.optOut).toBe(true);
    expect(lead.consent?.status).toBe('denied');
    expect(flow(state).outreachDrafts[0].status).toBe('rejected');
    expect(deal.nextAction?.text).toMatch(/do not contact/i);
    expect(recordOptOut(state, 999, 'missing', 'Test Operator').ok).toBe(false);
  });
});

describe('salesflow authorized imports', () => {
  const rows = [
    {
      company: 'Import Alpha',
      email: 'a@importalpha.example',
      consent: { status: 'granted', evidence: 'list-optin' },
    },
    { company: 'Import Beta', email: 'b@importbeta.example', consent: { status: 'unknown' } },
    {
      company: 'Import Gamma',
      email: 'c@importgamma.example',
      consent: { status: 'granted', evidence: 'list-optin' },
    },
    {
      company: 'Import Alpha',
      email: 'a@importalpha.example',
      consent: { status: 'granted', evidence: 'list-optin' },
    },
    { notes: 'row without identity', consent: { status: 'granted', evidence: 'signup' } },
  ];

  it('requires recorded consent for authorized imports and reports per-row outcomes', () => {
    const state = freshState();
    const result = importLeads(
      state,
      rows,
      { requireConsent: true, source: 'import', demo: true },
      'Import Runner',
    );

    expect(result.created).toBe(2);
    expect(result.duplicates).toBe(1);
    expect(result.rejected).toEqual([
      { index: 1, error: 'Authorized import requires recorded consent (consent.status must be "granted").' },
      { index: 4, error: 'Intake needs an email address or a company name.' },
    ]);
    expect(state.leads.every((lead) => lead.demo)).toBe(true);
    expect(state.leads.every((lead) => lead.source === 'import')).toBe(true);
  });

  it('accepts consent-unknown rows when the import is not gated', () => {
    const state = freshState();
    const result = importLeads(state, [rows[1]], { source: 'event' }, 'Import Runner');

    expect(result.created).toBe(1);
    expect(state.leads[0].source).toBe('event');
  });
});

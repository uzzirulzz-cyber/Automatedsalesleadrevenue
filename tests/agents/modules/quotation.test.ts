// tests/agents/modules/quotation.test.ts — split from the former
// tests/agentsModules.test.ts (zero behavior change; test bodies moved
// verbatim). Covers:
//   server/agents/agent03-quotation.ts
//   server/agents/agent04-negotiation.ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadDb, resetDb } from '../../../server/db.ts';
import {
  aiMock,
  day,
  fetchMock,
  getLead,
  nvidiaErrorOnce,
  nvidiaJsonOnce,
  nvidiaMalformedOnce,
  queuedFor,
  runTask,
  seedLead,
} from './helpers.ts';
import { QuotationAgent } from '../../../server/agents/agent03-quotation.ts';
import { NegotiationAgent } from '../../../server/agents/agent04-negotiation.ts';

// ---------------------------------------------------------------------------
// Mock the NVIDIA AI surface (re-based path for this split module; same factory
// body, referencing the shared helpers mocks). BaseAgent.callNvidia delegates
// to ai.callNvidia. It is replaced with a programmable vi.fn mock; the rest
// of the module keeps its real exports.
// ---------------------------------------------------------------------------
vi.mock('../../../server/ai.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  callNvidia: aiMock.callNvidia,
  scoreAndEnrichLead: aiMock.scoreAndEnrichLead,
}));

beforeEach(async () => {
  vi.stubEnv('MONGODB_URI', '');
  vi.stubEnv('MONGODB_DB', '');
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await resetDb();
  // Default NVIDIA response: valid-but-empty JSON object (exercises the
  // "AI answered with nothing useful" path unless a test overrides it).
  aiMock.callNvidia.mockReset();
  aiMock.callNvidia.mockImplementation(async () => ({ text: JSON.stringify({}) }));
  aiMock.scoreAndEnrichLead.mockReset();
  aiMock.scoreAndEnrichLead.mockResolvedValue({});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

// ---------------------------------------------------------------------------
// Agent 03: Quotation & Commercial Proposal Specialist
// ---------------------------------------------------------------------------
describe('agent03-quotation (QuotationAgent)', () => {
  const agent = new QuotationAgent();

  it('constructs with the agent-03 id', () => {
    expect(agent.agentId).toBe('agent-03-quotation');
  });

  it('rejects unknown task types', async () => {
    await expect(runTask(agent, 'price-warfare', {})).rejects.toThrow('Unknown task type: price-warfare');
  });

  it('generates a quotation from analyzed requirements: line items, 5% VAT, no independent discount', async () => {
    const lead = await seedLead({ stage: 'Proposal', dealValue: 2940 });
    nvidiaJsonOnce({
      products: [
        { sku: 'PB-SVC-BW-CMS', quantity: 2, rationale: 'Enterprise CMS core' },
        { sku: 'PB-SVC-WA-CRM', quantity: 1, rationale: 'WhatsApp CRM' },
      ],
      services: [],
      deliveryTimeline: '10 weeks',
      implementationApproach: 'phased',
      assumptions: ['content migration by customer'],
      risks: ['resource availability'],
    });

    await runTask(agent, 'generate-quotation', { leadId: lead.id });

    // 2 * $1,400 + 1 * $1,400 = $4,200 subtotal; 5% VAT = $210; discount locked at 0.
    const quotes = await agent.recallByTags(['quotation']);
    const quotation = quotes.find((r) => (r.value as Record<string, unknown>).leadId === lead.id)!
      .value as Record<string, any>;
    expect(quotation.quotationNumber).toMatch(/^QB-\d{8}$/);
    expect(quotation.items).toHaveLength(2);
    expect(quotation.items[0]).toMatchObject({
      sku: 'PB-SVC-BW-CMS',
      quantity: 2,
      unitPrice: 1400,
      lineTotal: 2800,
    });
    expect(quotation.subtotal).toBe(4200);
    expect(quotation.tax).toBeCloseTo(210);
    expect(quotation.discount).toBe(0); // Agent 03 cannot independently discount
    expect(quotation.total).toBeCloseTo(4410);
    expect(quotation.status).toBe('draft');
    expect(quotation.validityDays).toBe(30);
    expect(quotation.paymentTerms).toBe('50% upfront, 50% on delivery');
    expect(quotation.deliveryTimeline).toBe('10 weeks');

    const updated = (await getLead(lead.id))!;
    expect(updated.stage).toBe('Quotation_Generated');
    expect(updated.notes).toContain(`Quotation generated: ${quotation.quotationNumber} - $4,410`);

    const submits = await queuedFor(
      'agent-03-quotation',
      (t) => t.type === 'submit-quotation' && (t.payload.leadId as number) === lead.id,
    );
    expect(submits).toHaveLength(1);
    expect(submits[0].payload.quotationId).toBe(quotation.id);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('generates an empty quotation when the requirement analysis fails', async () => {
    const lead = await seedLead({ stage: 'Proposal' });
    nvidiaErrorOnce();
    await runTask(agent, 'generate-quotation', { leadId: lead.id });

    const quotes = await agent.recallByTags(['quotation']);
    const quotation = quotes.find((r) => (r.value as Record<string, unknown>).leadId === lead.id)!
      .value as Record<string, any>;
    expect(quotation.items).toEqual([]);
    expect(quotation.subtotal).toBe(0);
    expect(quotation.tax).toBe(0);
    expect(quotation.total).toBe(0);
    expect(quotation.deliveryTimeline).toBe('8-12 weeks'); // fallback analysis timeline

    const updated = (await getLead(lead.id))!;
    expect(updated.stage).toBe('Quotation_Generated');
    expect(updated.notes).toContain('$0');
  });

  it('throws when generating a quotation for a missing lead', async () => {
    await expect(runTask(agent, 'generate-quotation', { leadId: 424242 })).rejects.toThrow(
      'Lead 424242 not found',
    );
  });

  it('create-proposal and revise-quotation are planned no-ops that resolve', async () => {
    await expect(runTask(agent, 'create-proposal', { leadId: 1 })).resolves.toBeUndefined();
    await expect(
      runTask(agent, 'revise-quotation', { quotationId: 'quot-1', changes: { discount: 0 } }),
    ).resolves.toBeUndefined();
  });

  it('submits a quotation: records status in memory, advances the lead, queues tracking', async () => {
    const lead = await seedLead({ stage: 'Quotation_Generated' });
    const quotationId = `quot-${lead.id}`;
    await runTask(agent, 'submit-quotation', { leadId: lead.id, quotationId });

    const statuses = await agent.recallByTags(['quotation']);
    expect(statuses.some((r) => r.key === `quotation-${quotationId}-status` && r.value === 'submitted')).toBe(
      true,
    );

    const updated = (await getLead(lead.id))!;
    expect(updated.stage).toBe('Quotation_Submitted');
    expect(updated.notes).toContain(`Quotation ${quotationId} submitted to customer`);
    expect(updated.followUp).toBe(day(7));

    const tracking = await queuedFor(
      'agent-03-quotation',
      (t) => t.type === 'track-quotation' && (t.payload.leadId as number) === lead.id,
    );
    expect(tracking).toHaveLength(1);
  });

  it('throws when submitting a quotation for a missing lead', async () => {
    await expect(
      runTask(agent, 'submit-quotation', { leadId: 424242, quotationId: 'quot-x' }),
    ).rejects.toThrow('Lead 424242 not found');
  });

  it('track-quotation is a planned no-op that resolves', async () => {
    await expect(
      runTask(agent, 'track-quotation', { leadId: 1, quotationId: 'quot-x' }),
    ).resolves.toBeUndefined();
  });
});
// ---------------------------------------------------------------------------
// Agent 04: Sales Negotiation & Revenue Closing
// ---------------------------------------------------------------------------
describe('agent04-negotiation (NegotiationAgent)', () => {
  const agent = new NegotiationAgent();

  it('constructs with the agent-04 id', () => {
    expect(agent.agentId).toBe('agent-04-negotiation');
  });

  it('rejects unknown task types', async () => {
    await expect(runTask(agent, 'moon-the-deal', {})).rejects.toThrow('Unknown task type: moon-the-deal');
  });

  it('negotiates to agreement: stage Approved, terms recorded, payment link queued', async () => {
    const lead = await seedLead({ stage: 'Quotation_Submitted', dealValue: 4410 });
    nvidiaJsonOnce({ budget: { min: 3000, max: 5000, confidence: 'high' }, objections: ['price'] });
    nvidiaJsonOnce({ approach: 'collaborative', concessions: [], walkAwayPoint: 3500 });
    nvidiaJsonOnce({
      agreed: true,
      terms: '50/50 payment, delivery in 10 weeks',
      nextSteps: 'send payment link',
    });

    await runTask(agent, 'negotiate-deal', { leadId: lead.id });

    const updated = (await getLead(lead.id))!;
    expect(updated.stage).toBe('Approved');
    expect(updated.notes).toContain(
      'Deal negotiated: 50/50 payment, delivery in 10 weeks. Ready for payment.',
    );

    const payment = await queuedFor(
      'agent-04-negotiation',
      (t) => t.type === 'generate-payment-link' && (t.payload.leadId as number) === lead.id,
    );
    expect(payment).toHaveLength(1);
    expect(payment[0].priority).toBe(8);
    expect(aiMock.callNvidia).toHaveBeenCalledTimes(3);
  });

  it('negotiation without agreement keeps the lead in stage and re-queues negotiation', async () => {
    const lead = await seedLead({ stage: 'Negotiation', dealValue: 4410 });
    nvidiaJsonOnce({});
    nvidiaJsonOnce({});
    nvidiaJsonOnce({ agreed: false, terms: '', nextSteps: 'await procurement sign-off' });
    await runTask(agent, 'negotiate-deal', { leadId: lead.id });

    const updated = (await getLead(lead.id))!;
    expect(updated.stage).toBe('Negotiation'); // unchanged
    expect(updated.notes).toContain('Negotiation ongoing: await procurement sign-off');

    const requeued = await queuedFor(
      'agent-04-negotiation',
      (t) => t.type === 'negotiate-deal' && (t.payload.leadId as number) === lead.id && t.priority === 5,
    );
    expect(requeued.length).toBeGreaterThanOrEqual(1);
  });

  it('negotiation degrades to safe defaults when NVIDIA is unavailable (defaults to "not agreed")', async () => {
    const lead = await seedLead({ stage: 'Negotiation' });
    nvidiaErrorOnce();
    nvidiaErrorOnce();
    nvidiaErrorOnce();
    await runTask(agent, 'negotiate-deal', { leadId: lead.id });
    const updated = (await getLead(lead.id))!;
    expect(updated.stage).toBe('Negotiation');
    expect(updated.notes).toContain('Negotiation ongoing: Continue negotiation');
  });

  it('throws when negotiating for a missing lead', async () => {
    await expect(runTask(agent, 'negotiate-deal', { leadId: 424242 })).rejects.toThrow(
      'Lead 424242 not found',
    );
  });

  it('handles an objection with an AI-crafted response and remembers the exchange', async () => {
    const lead = await seedLead({ stage: 'Negotiation' });
    nvidiaJsonOnce({ response: 'We can phase delivery to spread cost.' });
    await runTask(agent, 'handle-objection', { leadId: lead.id, objection: 'too expensive' });

    const objections = await agent.recallByTags(['objection']);
    const record = objections.find((r) => (r.value as Record<string, unknown>).objection === 'too expensive');
    expect(record).toBeDefined();
    expect((record!.value as Record<string, unknown>).response).toBe('We can phase delivery to spread cost.');
    expect((await getLead(lead.id))!.stage).toBe('Negotiation'); // stage untouched
  });

  it('objection handling falls back to a canned response and is silent for missing leads', async () => {
    const lead = await seedLead();
    nvidiaMalformedOnce();
    await runTask(agent, 'handle-objection', { leadId: lead.id, objection: 'timeline too long' });
    const objections = await agent.recallByTags(['objection']);
    const record = objections.find(
      (r) => (r.value as Record<string, unknown>).objection === 'timeline too long',
    );
    expect((record!.value as Record<string, unknown>).response).toContain(
      'I understand your concern about timeline too long',
    );

    await expect(
      runTask(agent, 'handle-objection', { leadId: 424242, objection: 'x' }),
    ).resolves.toBeUndefined();
  });

  it('revise-quotation is an authorized-changes no-op that resolves', async () => {
    await expect(
      runTask(agent, 'revise-quotation', { quotationId: 'quot-1', changes: { paymentTerms: 'Net-30' } }),
    ).resolves.toBeUndefined();
  });

  it('generates a payment link, moves the lead to Payment_Pending, and queues verification', async () => {
    const lead = await seedLead({ stage: 'Approved', dealValue: 4410 });
    await runTask(agent, 'generate-payment-link', { leadId: lead.id, terms: { payment: '50/50' } });

    const updated = (await getLead(lead.id))!;
    expect(updated.stage).toBe('Payment_Pending');
    expect(updated.notes).toMatch(/Payment link generated: https:\/\/pay\.playbeat\.digital\/\d+-\d+/);
    expect(updated.notes).toContain('"payment":"50/50"');
    expect(updated.followUp).toBe(day(3));

    const verify = await queuedFor(
      'agent-04-negotiation',
      (t) => t.type === 'verify-payment' && (t.payload.leadId as number) === lead.id,
    );
    expect(verify).toHaveLength(1);
    expect(verify[0].payload.paymentLink).toMatch(/^https:\/\/pay\.playbeat\.digital\//);
  });

  it('throws when generating a payment link for a missing lead', async () => {
    await expect(runTask(agent, 'generate-payment-link', { leadId: 424242 })).rejects.toThrow(
      'Lead 424242 not found',
    );
  });

  it('verifies a successful payment: stage Payment_Verified and close-deal queued', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.99); // > 0.7 → verified
    const lead = await seedLead({ stage: 'Payment_Pending', dealValue: 4410 });
    await runTask(agent, 'verify-payment', {
      leadId: lead.id,
      paymentLink: 'https://pay.playbeat.digital/x',
    });

    const updated = (await getLead(lead.id))!;
    expect(updated.stage).toBe('Payment_Verified');
    expect(updated.notes).toContain('Payment verified. Order confirmed.');
    const closing = await queuedFor(
      'agent-04-negotiation',
      (t) => t.type === 'close-deal' && (t.payload.leadId as number) === lead.id,
    );
    expect(closing).toHaveLength(1);
  });

  it('handles an unverified payment: follow-up date set and verification re-queued', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.01); // ≤ 0.7 → not verified
    const lead = await seedLead({ stage: 'Payment_Pending', dealValue: 4410 });
    await runTask(agent, 'verify-payment', {
      leadId: lead.id,
      paymentLink: 'https://pay.playbeat.digital/x',
    });

    const updated = (await getLead(lead.id))!;
    expect(updated.stage).toBe('Payment_Pending');
    expect(updated.notes).toContain('Payment not yet received. Follow-up scheduled.');
    expect(updated.followUp).toBe(day(2));
    const requed = await queuedFor(
      'agent-04-negotiation',
      (t) => t.type === 'verify-payment' && (t.payload.leadId as number) === lead.id && t.priority === 3,
    );
    expect(requed.length).toBeGreaterThanOrEqual(1);
  });

  it('payment verification is a silent no-op when the lead disappeared', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.99);
    await expect(
      runTask(agent, 'verify-payment', { leadId: 424242, paymentLink: 'x' }),
    ).resolves.toBeUndefined();
  });

  it('closes a won deal: deposits revenue into the wallet, stage Won, and hands off to fulfillment', async () => {
    const before = (await loadDb()).wallet.usd;
    const lead = await seedLead({ stage: 'Payment_Verified', dealValue: 1234 });
    await runTask(agent, 'close-deal', { leadId: lead.id });

    const state = await loadDb();
    expect(state.wallet.usd).toBeCloseTo(before + 1234);
    const updated = state.leads.find((l) => l.id === lead.id)!;
    expect(updated.stage).toBe('Won');
    expect(updated.notes).toContain(
      'DEAL CLOSED - $1234 revenue recognized. Handoff to Agent 05 for fulfillment.',
    );

    const revenue = await agent.recallByTags(['revenue']);
    expect(revenue.some((r) => (r.value as Record<string, unknown>).leadId === lead.id)).toBe(true);

    // The handoff task is enqueued under agent-04's own queue (cross-agent handoff payload).
    const handoff = await queuedFor(
      'agent-04-negotiation',
      (t) => t.type === 'start-fulfillment' && (t.payload.leadId as number) === lead.id,
    );
    expect(handoff).toHaveLength(1);
    expect(handoff[0].payload.dealValue).toBe(1234);
  });

  it('close-deal is a silent no-op when the lead disappeared', async () => {
    const before = (await loadDb()).wallet.usd;
    await expect(runTask(agent, 'close-deal', { leadId: 424242 })).resolves.toBeUndefined();
    expect((await loadDb()).wallet.usd).toBeCloseTo(before);
  });
});

// tests/agentsModules.test.ts — hermetic unit tests for the five business-agent modules:
//   server/agents/agent01-intelligence.ts
//   server/agents/agent02-development.ts
//   server/agents/agent03-quotation.ts
//   server/agents/agent04-negotiation.ts
//   server/agents/agent05-fulfillment.ts
//
// WRITE-TESTS-ONLY artifact: no source files are modified. The agents are exercised
// through the protected BaseAgent.executeTask dispatch (never via start(), so no
// real intervals/timers are created). Every NVIDIA call is intercepted by mocking
// server/ai.ts (both the static `callNvidia` used by BaseAgent.nvidiaJson and the
// dynamically imported `scoreAndEnrichLead` used by agent01). MongoDB is kept
// unconfigured (MONGODB_URI stubbed empty) so queue/memory fall back to their
// in-memory implementations, and the workspace db runs against the per-worker
// PLAYBEAT_DATA_DIR from tests/setup.ts. globalThis.fetch is stubbed with a vi.fn
// that must never be called — any stray network attempt fails the suite.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentTask, Lead } from '../server/agents/types.ts';
import { loadDb, resetDb, saveDb } from '../server/db.ts';
import { getAgentTasks } from '../server/agents/queue.ts';
import { IntelligenceAgent } from '../server/agents/agent01-intelligence.ts';
import { DevelopmentAgent } from '../server/agents/agent02-development.ts';
import { QuotationAgent } from '../server/agents/agent03-quotation.ts';
import { NegotiationAgent } from '../server/agents/agent04-negotiation.ts';
import { FulfillmentAgent } from '../server/agents/agent05-fulfillment.ts';

// ---------------------------------------------------------------------------
// Mock the NVIDIA AI surface. BaseAgent.callNvidia delegates to ai.callNvidia;
// agent01 dynamically imports scoreAndEnrichLead. Both are replaced with
// programmable vi.fn mocks; the rest of the module keeps its real exports.
// ---------------------------------------------------------------------------
const aiMock = vi.hoisted(() => ({
  callNvidia: vi.fn(),
  scoreAndEnrichLead: vi.fn(),
}));

vi.mock('../server/ai.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  callNvidia: aiMock.callNvidia,
  scoreAndEnrichLead: aiMock.scoreAndEnrichLead,
}));

const fetchMock = vi.fn();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function makeTask(type: string, payload: Record<string, unknown>): AgentTask {
  return {
    id: `task-${type}-${Math.random().toString(36).slice(2)}`,
    agentId: 'agent-01-intelligence',
    type,
    payload,
    priority: 5,
    status: 'running' as const,
    createdAt: new Date().toISOString(),
    retryCount: 0,
    maxRetries: 3,
  };
}

// Execute a task against an agent via the protected BaseAgent.executeTask.
const runTask = (agent: unknown, type: string, payload: Record<string, unknown>) =>
  (agent as { executeTask(t: AgentTask): Promise<void> }).executeTask(makeTask(type, payload));

let leadSeq = 100;
async function seedLead(overrides: Partial<Lead> = {}): Promise<Lead> {
  const state = await loadDb();
  const lead: Lead = {
    id: 9000 + leadSeq++,
    name: 'Test Buyer',
    company: 'Acme GmbH',
    email: 'buyer@acme.test',
    phone: '+49-30-000',
    country: 'DE',
    industry: 'Manufacturing',
    stage: 'New',
    score: 50,
    dealValue: 5000,
    enriched: false,
    whatsappVerified: false,
    notes: 'seed-notes',
    followUp: '',
    createdAt: new Date().toISOString().slice(0, 10),
    ...overrides,
  };
  state.leads.unshift(lead);
  await saveDb(state);
  return lead;
}

async function getLead(id: number): Promise<Lead | undefined> {
  return (await loadDb()).leads.find((l) => l.id === id);
}

// Queue assertions: the in-memory queue is module-scoped and shared across tests
// in this file, so always filter by the payload relevant to the current test.
async function queuedFor(agentId: string, predicate: (t: AgentTask) => boolean): Promise<AgentTask[]> {
  const tasks = await getAgentTasks(agentId as AgentTask['agentId']);
  return tasks.filter(predicate);
}

const nvidiaJsonOnce = (value: unknown) =>
  aiMock.callNvidia.mockResolvedValueOnce({ text: JSON.stringify(value) });
const nvidiaErrorOnce = () =>
  aiMock.callNvidia.mockResolvedValueOnce({
    error: 'NVIDIA_API_KEY is not configured in Settings > Secrets.',
    statusCode: 503,
  });
const nvidiaMalformedOnce = () => aiMock.callNvidia.mockResolvedValueOnce({ text: 'not-json{' });

const day = (offsetDays: number) => new Date(Date.now() + offsetDays * 86400000).toISOString().slice(0, 10);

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
// Agent 01: Global Business Intelligence & Prospecting
// ---------------------------------------------------------------------------
describe('agent01-intelligence (IntelligenceAgent)', () => {
  const agent = new IntelligenceAgent();

  it('constructs with the agent-01 id and exposes base metadata', () => {
    expect(agent.agentId).toBe('agent-01-intelligence');
    expect(agent.isRunning).toBe(false);
  });

  it('rejects unknown task types', async () => {
    await expect(runTask(agent, 'teleport-lead', {})).rejects.toThrow('Unknown task type: teleport-lead');
  });

  it('discovers prospects end-to-end: creates leads from simulated prospects and stores the strategy', async () => {
    nvidiaJsonOnce({
      searchQueries: ['b2b manufacturing DE'],
      dataSources: ['LinkedIn'],
      qualificationCriteria: { minScore: 60 },
      maxResults: 2,
    });
    await runTask(agent, 'discover-prospects', { region: 'EU', industry: 'Manufacturing', maxResults: 2 });

    const state = await loadDb();
    expect(state.leads).toHaveLength(2); // maxResults=2 sliced the 3 canned prospects
    for (const lead of state.leads) {
      expect(lead.stage).toBe('New');
      expect(lead.score).toBe(50);
      expect(lead.dealValue).toBe(5000);
      expect(['LinkedIn', 'Apollo', 'Clearbit']).toContain(lead.source); // prospect's source wins
    }
    expect(state.leads.some((l) => l.company === 'Acme Industries')).toBe(true);
    expect(state.leads.some((l) => l.company === 'GlobalTech')).toBe(true);

    const strategies = await agent.recallByTags(['strategy']);
    expect(
      strategies.some(
        (r) => ((r.value as Record<string, unknown>).dataSources as string[] | undefined)?.[0] === 'LinkedIn',
      ),
    ).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('falls back to a default prospecting strategy when NVIDIA returns an error', async () => {
    nvidiaErrorOnce();
    await runTask(agent, 'discover-prospects', { region: 'Global', industry: 'Technology' });
    // Default strategy has no maxResults → all 3 simulated prospects become leads.
    expect((await loadDb()).leads).toHaveLength(3);
  });

  it('falls back when NVIDIA returns malformed JSON', async () => {
    nvidiaMalformedOnce();
    await runTask(agent, 'discover-prospects', { region: 'AE', industry: 'Real Estate' });
    expect((await loadDb()).leads).toHaveLength(3);
  });

  it('enriches an existing lead with researched fields and notes', async () => {
    const lead = await seedLead();
    nvidiaJsonOnce({
      summary: 'Mid-size manufacturer expanding digitally.',
      fields: { website: 'https://acme.example', phone: '+49-30-123' },
    });
    await runTask(agent, 'enrich-lead', { leadId: lead.id });

    const updated = (await getLead(lead.id))!;
    expect(updated.enriched).toBe(true);
    expect(updated.website).toBe('https://acme.example');
    expect(updated.notes).toContain('Enrichment: Mid-size manufacturer expanding digitally.');

    const enrichments = await agent.recallByTags(['enrichment']);
    expect(enrichments.some((r) => r.key === `enrichment-${lead.id}`)).toBe(true);
  });

  it('enrichment tolerates NVIDIA failure and still flags the lead as enriched', async () => {
    const lead = await seedLead();
    nvidiaErrorOnce();
    await runTask(agent, 'enrich-lead', { leadId: lead.id });
    const updated = (await getLead(lead.id))!;
    expect(updated.enriched).toBe(true);
    expect(updated.notes).toContain('Enrichment: ');
  });

  it('throws when enriching or scoring a lead that does not exist', async () => {
    await expect(runTask(agent, 'enrich-lead', { leadId: 424242 })).rejects.toThrow('Lead 424242 not found');
    await expect(runTask(agent, 'score-lead', { leadId: 424242 })).rejects.toThrow('Lead 424242 not found');
  });

  it('scores a lead via scoreAndEnrichLead and persists the score with rationale', async () => {
    const lead = await seedLead();
    aiMock.scoreAndEnrichLead.mockResolvedValueOnce({ score: 87, rationale: 'strong ICP fit' });
    await runTask(agent, 'score-lead', { leadId: lead.id });

    const updated = (await getLead(lead.id))!;
    expect(updated.score).toBe(87);
    expect(updated.enriched).toBe(true);
    expect(updated.notes).toContain('AI Score: 87/100 - strong ICP fit');
    expect(aiMock.scoreAndEnrichLead).toHaveBeenCalledTimes(1);
    expect((aiMock.scoreAndEnrichLead.mock.calls[0][0] as Lead).id).toBe(lead.id);
  });

  it('scoring is a no-op when the AI returns no score', async () => {
    const lead = await seedLead();
    aiMock.scoreAndEnrichLead.mockResolvedValueOnce({});
    await runTask(agent, 'score-lead', { leadId: lead.id });
    const updated = (await getLead(lead.id))!;
    expect(updated.score).toBe(50);
    expect(updated.notes).toBe('seed-notes');
  });

  it('initiates email outreach: updates stage, notes, follow-up, and schedules a follow-up task', async () => {
    const lead = await seedLead();
    nvidiaJsonOnce({ subject: 'PlayBeat for Acme', body: 'A tailored value pitch.' });
    await runTask(agent, 'initiate-outreach', { leadId: lead.id, channel: 'email' });

    const updated = (await getLead(lead.id))!;
    expect(updated.stage).toBe('Contacted');
    expect(updated.notes).toContain('EMAIL outreach sent: PlayBeat for Acme');
    expect(updated.followUp).toBe(day(3));

    const followups = await queuedFor(
      'agent-01-intelligence',
      (t) => t.type === 'schedule-followup' && (t.payload.leadId as number) === lead.id,
    );
    expect(followups).toHaveLength(1);
    expect(followups[0].payload).toMatchObject({ leadId: lead.id, channel: 'email', attempt: 1 });
  });

  it('initiates whatsapp outreach using the body when no subject is provided', async () => {
    const lead = await seedLead();
    nvidiaJsonOnce({ body: 'Short pitch under 160 chars.' });
    await runTask(agent, 'initiate-outreach', { leadId: lead.id, channel: 'whatsapp' });

    const updated = (await getLead(lead.id))!;
    expect(updated.notes).toContain('WHATSAPP outreach sent: Short pitch under 160 chars.');
  });

  it('uses the default outreach copy when NVIDIA fails', async () => {
    const lead = await seedLead();
    nvidiaErrorOnce();
    await runTask(agent, 'initiate-outreach', { leadId: lead.id, channel: 'email' });
    const updated = (await getLead(lead.id))!;
    expect(updated.stage).toBe('Contacted');
    expect(updated.notes).toContain('EMAIL outreach sent: Partnership Opportunity');
  });

  it('throws when initiating outreach for a missing lead', async () => {
    await expect(runTask(agent, 'initiate-outreach', { leadId: 424242 })).rejects.toThrow(
      'Lead 424242 not found',
    );
  });

  it('stops scheduling follow-ups once max attempts are exceeded', async () => {
    const lead = await seedLead();
    await runTask(agent, 'schedule-followup', { leadId: lead.id, attempt: 4 });
    const updated = (await getLead(lead.id))!;
    expect(updated.stage).toBe('New'); // untouched
    expect(
      await queuedFor(
        'agent-01-intelligence',
        (t) => t.type === 'schedule-followup' && t.payload.attempt === 5,
      ),
    ).toHaveLength(0);
  });

  it('skips follow-up when the lead has already progressed to Qualified', async () => {
    const lead = await seedLead({ stage: 'Qualified' });
    await runTask(agent, 'schedule-followup', { leadId: lead.id, attempt: 1 });
    const updated = (await getLead(lead.id))!;
    expect(updated.stage).toBe('Qualified');
    expect(updated.notes).toBe('seed-notes');
  });

  it('sends a follow-up for a still-cold lead and chains the next attempt', async () => {
    const lead = await seedLead({ stage: 'Contacted' });
    nvidiaJsonOnce({ subject: 'Following up', body: 'Any thoughts?' });
    await runTask(agent, 'schedule-followup', { leadId: lead.id, attempt: 2 });

    const updated = (await getLead(lead.id))!;
    expect(updated.notes).toContain('EMAIL outreach sent: Following up');
    const chained = await queuedFor(
      'agent-01-intelligence',
      (t) =>
        t.type === 'schedule-followup' && (t.payload.leadId as number) === lead.id && t.payload.attempt === 3,
    );
    expect(chained).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Agent 02: Business Development & Customer Acquisition
// ---------------------------------------------------------------------------
describe('agent02-development (DevelopmentAgent)', () => {
  const agent = new DevelopmentAgent();

  it('constructs with the agent-02 id', () => {
    expect(agent.agentId).toBe('agent-02-development');
  });

  it('rejects unknown task types', async () => {
    await expect(runTask(agent, 'vibe-check', {})).rejects.toThrow('Unknown task type: vibe-check');
  });

  it('engages a lead: personalizes the opener, updates the lead, and queues a discovery call', async () => {
    const lead = await seedLead();
    nvidiaJsonOnce({ opener: 'Hi Buyer, Acme is scaling fast!', strategy: 'consultative discovery' });
    await runTask(agent, 'engage-lead', { leadId: lead.id, source: 'linkedin' });

    const updated = (await getLead(lead.id))!;
    expect(updated.stage).toBe('Contacted');
    expect(updated.notes).toContain('Agent 02 engagement initiated from linkedin.');
    expect(updated.notes).toContain('Hi Buyer, Acme is scaling fast!');
    expect(updated.followUp).toBe(day(2));

    const discovery = await queuedFor(
      'agent-02-development',
      (t) => t.type === 'discovery-call' && (t.payload.leadId as number) === lead.id,
    );
    expect(discovery).toHaveLength(1);
    expect(discovery[0].priority).toBe(8);
  });

  it('engagement falls back to a default opener when NVIDIA fails', async () => {
    const lead = await seedLead();
    nvidiaErrorOnce();
    await runTask(agent, 'engage-lead', { leadId: lead.id, source: 'webhook' });
    const updated = (await getLead(lead.id))!;
    expect(updated.notes).toContain('Hi Test Buyer, I noticed Acme GmbH...');
  });

  it('throws when engaging a missing lead', async () => {
    await expect(runTask(agent, 'engage-lead', { leadId: 424242 })).rejects.toThrow('Lead 424242 not found');
  });

  it('runs discovery: plans, simulates findings, advances the lead, and queues the value-prop task', async () => {
    const lead = await seedLead({ stage: 'Contacted' });
    nvidiaJsonOnce({
      objectives: ['map pain'],
      questions: [{ category: 'goals', question: 'What next?', why: 'alignment' }],
      successCriteria: ['budget confirmed'],
    });
    nvidiaJsonOnce({
      summary: 'Needs CMS + automation; budget approved.',
      requirements: { productsNeeded: ['PB-SVC-BW-CMS'], timeline: 'immediate' },
    });

    await runTask(agent, 'discovery-call', { leadId: lead.id });

    const updated = (await getLead(lead.id))!;
    expect(updated.stage).toBe('Engaged');
    expect(updated.notes).toContain('Discovery completed: Needs CMS + automation; budget approved.');

    const next = await queuedFor(
      'agent-02-development',
      (t) => t.type === 'present-value-prop' && (t.payload.leadId as number) === lead.id,
    );
    expect(next).toHaveLength(1);
    expect((next[0].payload.findings as Record<string, unknown>).requirements).toMatchObject({
      timeline: 'immediate',
    });
    expect(aiMock.callNvidia).toHaveBeenCalledTimes(2);
  });

  it('discovery degrades gracefully when NVIDIA is unavailable', async () => {
    const lead = await seedLead({ stage: 'Contacted' });
    nvidiaErrorOnce();
    nvidiaErrorOnce();
    await runTask(agent, 'discovery-call', { leadId: lead.id });
    const updated = (await getLead(lead.id))!;
    expect(updated.stage).toBe('Engaged');
    expect(updated.notes).toContain('Discovery completed: Discovery completed'); // default summary
  });

  it('throws when running discovery on a missing lead', async () => {
    await expect(runTask(agent, 'discovery-call', { leadId: 424242 })).rejects.toThrow(
      'Lead 424242 not found',
    );
  });

  it('presents the value proposition, advances to Requirements_Collected, and schedules a meeting', async () => {
    const lead = await seedLead({ stage: 'Engaged' });
    nvidiaJsonOnce({ summary: '300% ROI in 6 months.', slides: ['s1'], recommendedPackages: ['p1'] });
    await runTask(agent, 'present-value-prop', { leadId: lead.id, findings: { summary: 'needs CMS' } });

    const updated = (await getLead(lead.id))!;
    expect(updated.stage).toBe('Requirements_Collected');
    expect(updated.notes).toContain('Value proposition presented: 300% ROI in 6 months.');

    const meeting = await queuedFor(
      'agent-02-development',
      (t) => t.type === 'schedule-meeting' && (t.payload.leadId as number) === lead.id,
    );
    expect(meeting).toHaveLength(1);
    expect((meeting[0].payload.proposition as Record<string, unknown>).summary).toBe('300% ROI in 6 months.');
  });

  it('value proposition falls back to a default summary on malformed AI JSON', async () => {
    const lead = await seedLead({ stage: 'Engaged' });
    nvidiaMalformedOnce();
    await runTask(agent, 'present-value-prop', { leadId: lead.id, findings: {} });
    const updated = (await getLead(lead.id))!;
    expect(updated.notes).toContain('Value proposition presented: Value proposition generated');
  });

  it('throws when presenting to a missing lead', async () => {
    await expect(runTask(agent, 'present-value-prop', { leadId: 424242 })).rejects.toThrow(
      'Lead 424242 not found',
    );
  });

  it('schedules a meeting for an existing lead (notes + follow-up) and is a silent no-op for a missing one', async () => {
    const lead = await seedLead({ stage: 'Requirements_Collected' });
    await runTask(agent, 'schedule-meeting', { leadId: lead.id });
    const updated = (await getLead(lead.id))!;
    expect(updated.notes).toContain('Meeting scheduled: Discovery presentation & demo');
    expect(updated.followUp).toBe(day(7));

    await expect(runTask(agent, 'schedule-meeting', { leadId: 424242 })).resolves.toBeUndefined();
  });

  it('follow-up is a safe no-op whether or not the lead exists', async () => {
    const lead = await seedLead();
    await expect(runTask(agent, 'follow-up', { leadId: lead.id })).resolves.toBeUndefined();
    await expect(runTask(agent, 'follow-up', { leadId: 424242 })).resolves.toBeUndefined();
    expect((await getLead(lead.id))!.notes).toBe('seed-notes');
  });

  it('creates an opportunity for an existing lead (stage Proposal) and skips missing leads', async () => {
    const lead = await seedLead({ stage: 'Requirements_Collected' });
    await runTask(agent, 'create-opportunity', { leadId: lead.id });
    const updated = (await getLead(lead.id))!;
    expect(updated.stage).toBe('Proposal');
    expect(updated.notes).toContain('Opportunity created - ready for quotation (Agent 03)');

    await expect(runTask(agent, 'create-opportunity', { leadId: 424242 })).resolves.toBeUndefined();
  });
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

// ---------------------------------------------------------------------------
// Agent 05: Customer Success, Project Fulfillment & Handover
// ---------------------------------------------------------------------------
describe('agent05-fulfillment (FulfillmentAgent)', () => {
  const agent = new FulfillmentAgent();
  let projectSeq = 0;

  const seedProject = async (projectId: string, overrides: Record<string, unknown> = {}) => {
    await agent.remember(
      `project-${projectId}`,
      {
        id: projectId,
        leadId: 1,
        customerName: 'Test Buyer',
        customerCompany: 'Acme GmbH',
        customerEmail: 'buyer@acme.test',
        dealValue: 1234,
        fulfillmentType: 'software-implementation',
        status: 'initiated',
        milestones: [],
        assignedTeam: [],
        createdAt: new Date().toISOString(),
        targetDeliveryDate: day(60),
        ...overrides,
      },
      365,
      ['project'],
    );
    return projectId;
  };

  const recallProject = async (projectId: string) =>
    (await agent.recall(`project-${projectId}`)) as Record<string, any>;

  it('constructs with the agent-05 id', () => {
    expect(agent.agentId).toBe('agent-05-fulfillment');
  });

  it('rejects unknown task types', async () => {
    await expect(runTask(agent, 'party', {})).rejects.toThrow('Unknown task type: party');
  });

  it('starts fulfillment: creates a project record, advances the lead, and queues team assignment', async () => {
    const lead = await seedLead({ stage: 'Won', dealValue: 1234 });
    await runTask(agent, 'start-fulfillment', { leadId: lead.id, dealValue: 1234 });

    const projects = await agent.recallByTags(['project']);
    const project = projects.find((r) => (r.value as Record<string, unknown>).leadId === lead.id)!
      .value as Record<string, any>;
    expect(project.id).toMatch(/^PRJ-\d{8}$/);
    expect(project.status).toBe('initiated');
    expect(project.fulfillmentType).toBe('software-implementation');
    expect(project.dealValue).toBe(1234);
    expect(project.targetDeliveryDate).toBe(day(60));
    expect(project.milestones).toEqual([]);

    const updated = (await getLead(lead.id))!;
    expect(updated.stage).toBe('Fulfillment');
    expect(updated.notes).toContain(`Fulfillment started. Project: ${project.id}`);

    const assignment = await queuedFor(
      'agent-05-fulfillment',
      (t) => t.type === 'assign-delivery' && (t.payload.leadId as number) === lead.id,
    );
    expect(assignment).toHaveLength(1);
    expect(assignment[0].payload.projectId).toBe(project.id);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('throws when starting fulfillment for a missing lead', async () => {
    await expect(runTask(agent, 'start-fulfillment', { leadId: 424242, dealValue: 1 })).rejects.toThrow(
      'Lead 424242 not found',
    );
  });

  it('create-project (detailed planning) is a documented no-op that resolves', async () => {
    await expect(runTask(agent, 'create-project', { projectId: 'PRJ-PLAN' })).resolves.toBeUndefined();
  });

  it('assigns a delivery team and builds the eight-milestone plan', async () => {
    const projectId = await seedProject(`PRJ-A${projectSeq++}`);
    nvidiaJsonOnce({
      team: [
        { role: 'Project Manager', name: 'Sarah Chen', email: 'sarah@playbeat.digital', allocationPct: 50 },
      ],
    });
    await runTask(agent, 'assign-delivery', { leadId: 1, projectId });

    const project = await recallProject(projectId);
    expect(project.status).toBe('assigned');
    expect(project.assignedTeam).toHaveLength(1);
    expect(project.assignedTeam[0].role).toBe('Project Manager');
    expect(project.milestones).toHaveLength(8);
    for (const [i, ms] of (project.milestones as Array<Record<string, unknown>>).entries()) {
      expect(ms.id).toBe(`ms-${i + 1}`);
      expect(ms.status).toBe('pending');
      expect(ms.assigneeRole).toBeTruthy();
    }
    expect((project.milestones as Array<Record<string, unknown>>)[0].name).toBe(
      'Kickoff & Requirements Finalization',
    );

    const tracking = await queuedFor(
      'agent-05-fulfillment',
      (t) => t.type === 'track-milestones' && t.payload.projectId === projectId,
    );
    expect(tracking).toHaveLength(1);
  });

  it('team assignment tolerates an empty AI team suggestion', async () => {
    const projectId = await seedProject(`PRJ-B${projectSeq++}`);
    nvidiaMalformedOnce();
    await runTask(agent, 'assign-delivery', { leadId: 1, projectId });
    const project = await recallProject(projectId);
    expect(project.assignedTeam).toEqual([]);
    expect(project.milestones).toHaveLength(8);
  });

  it('throws when assigning delivery for an unknown project', async () => {
    await expect(runTask(agent, 'assign-delivery', { leadId: 1, projectId: 'PRJ-MISSING' })).rejects.toThrow(
      'Project PRJ-MISSING not found',
    );
  });

  it('tracks milestones: sends reminders for due-soon work and escalates overdue work', async () => {
    const projectId = await seedProject(`PRJ-C${projectSeq++}`, {
      milestones: [
        { id: 'ms-1', name: 'Due soon', dueDate: day(2), status: 'pending' },
        { id: 'ms-2', name: 'Overdue', dueDate: day(-5), status: 'pending' },
      ],
    });
    await runTask(agent, 'track-milestones', { projectId });

    const escalations = await queuedFor(
      'agent-05-fulfillment',
      (t) => t.type === 'resolve-blocker' && t.payload.projectId === projectId,
    );
    expect(escalations).toHaveLength(1);
    expect(escalations[0].payload).toMatchObject({ projectId, milestoneId: 'ms-2', type: 'overdue' });
    expect(escalations[0].priority).toBe(10);

    const status = await queuedFor(
      'agent-05-fulfillment',
      (t) => t.type === 'communicate-status' && t.payload.projectId === projectId,
    );
    expect(status).toHaveLength(1);
    const next = await queuedFor(
      'agent-05-fulfillment',
      (t) => t.type === 'track-milestones' && t.payload.projectId === projectId && t.priority === 3,
    );
    expect(next).toHaveLength(1);
  });

  it('milestone tracking is a silent no-op for an unknown project', async () => {
    await expect(runTask(agent, 'track-milestones', { projectId: 'PRJ-MISSING' })).resolves.toBeUndefined();
  });

  it('communicates a status report with progress, current phase, and next milestone', async () => {
    const projectId = await seedProject(`PRJ-D${projectSeq++}`, {
      milestones: [
        { id: 'ms-1', name: 'Kickoff', dueDate: day(-10), status: 'completed' },
        { id: 'ms-2', name: 'Sprint 1', dueDate: day(3), status: 'in_progress' },
        { id: 'ms-3', name: 'Sprint 2', dueDate: day(20), status: 'pending' },
      ],
    });
    await runTask(agent, 'communicate-status', { projectId });

    const reports = await agent.recallByTags(['communication']);
    const report = reports.find((r) => (r.value as Record<string, unknown>).projectId === projectId)!
      .value as Record<string, any>;
    expect(report.progressPct).toBe(33);
    expect(report.completedMilestones).toBe(1);
    expect(report.totalMilestones).toBe(3);
    expect(report.currentPhase).toBe('Sprint 1');
    expect(report.nextMilestone).toBe('Sprint 2');
    expect(report.budgetStatus).toBe('on-track');
    expect(report.timelineStatus).toBe('on-track');
  });

  it('status reporting on a project with no milestones reports "Not Started" and 0% progress', async () => {
    const projectId = await seedProject(`PRJ-E${projectSeq++}`, { milestones: [] });
    await runTask(agent, 'communicate-status', { projectId });
    const reports = await agent.recallByTags(['communication']);
    const report = reports.find((r) => (r.value as Record<string, unknown>).projectId === projectId)!
      .value as Record<string, any>;
    expect(report.progressPct).toBe(0);
    expect(report.currentPhase).toBe('Not Started');
    expect(report.nextMilestone).toBe('Complete');
  });

  it('status communication is a silent no-op for an unknown project', async () => {
    await expect(runTask(agent, 'communicate-status', { projectId: 'PRJ-MISSING' })).resolves.toBeUndefined();
  });

  it('resolve-blocker is a documented no-op that resolves', async () => {
    await expect(
      runTask(agent, 'resolve-blocker', { projectId: 'PRJ-X', type: 'overdue' }),
    ).resolves.toBeUndefined();
  });

  it('refuses delivery while milestones are incomplete and completes delivery when all are done', async () => {
    const partialId = await seedProject(`PRJ-F${projectSeq++}`, {
      milestones: [
        { id: 'ms-1', name: 'Kickoff', dueDate: day(-1), status: 'completed' },
        { id: 'ms-2', name: 'Build', dueDate: day(5), status: 'pending' },
      ],
    });
    await runTask(agent, 'deliver-project', { projectId: partialId });
    let project = await recallProject(partialId);
    expect(project.status).toBe('initiated'); // not delivered

    const doneId = await seedProject(`PRJ-G${projectSeq++}`, {
      milestones: [{ id: 'ms-1', name: 'Kickoff', dueDate: day(-20), status: 'completed' }],
    });
    await runTask(agent, 'deliver-project', { projectId: doneId });
    project = await recallProject(doneId);
    expect(project.status).toBe('delivered');
    expect(project.deliveredAt).toBeTruthy();
    expect(project.deliverables).toHaveLength(4);
    expect((project.deliverables as Array<Record<string, unknown>>)[0]).toMatchObject({
      name: 'Source Code Repository',
      type: 'github',
    });

    const acceptance = await queuedFor(
      'agent-05-fulfillment',
      (t) => t.type === 'obtain-acceptance' && t.payload.projectId === doneId,
    );
    expect(acceptance).toHaveLength(1);
  });

  it('delivery is a silent no-op for an unknown project', async () => {
    await expect(runTask(agent, 'deliver-project', { projectId: 'PRJ-MISSING' })).resolves.toBeUndefined();
  });

  it('records customer acceptance and queues project closure', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.99); // > 0.2 → accepted
    const projectId = await seedProject(`PRJ-H${projectSeq++}`, { status: 'delivered' });
    await runTask(agent, 'obtain-acceptance', { projectId });

    const project = await recallProject(projectId);
    expect(project.status).toBe('accepted');
    expect(project.acceptedAt).toBeTruthy();
    const closing = await queuedFor(
      'agent-05-fulfillment',
      (t) => t.type === 'close-project' && t.payload.projectId === projectId,
    );
    expect(closing).toHaveLength(1);
  });

  it('handles acceptance rejection: revision needed and a blocker queued', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.01); // ≤ 0.2 → rejected
    const projectId = await seedProject(`PRJ-I${projectSeq++}`, { status: 'delivered' });
    await runTask(agent, 'obtain-acceptance', { projectId });

    const project = await recallProject(projectId);
    expect(project.status).toBe('revision_needed');
    const blockers = await queuedFor(
      'agent-05-fulfillment',
      (t) => t.type === 'resolve-blocker' && t.payload.projectId === projectId,
    );
    expect(blockers).toHaveLength(1);
    expect(blockers[0].payload.type).toBe('acceptance_rejected');
  });

  it('acceptance handling is a silent no-op for an unknown project', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.99);
    await expect(runTask(agent, 'obtain-acceptance', { projectId: 'PRJ-MISSING' })).resolves.toBeUndefined();
  });

  it('closes the project: closed_won status plus a recorded satisfaction survey', async () => {
    const projectId = await seedProject(`PRJ-J${projectSeq++}`, { status: 'accepted' });
    await runTask(agent, 'close-project', { projectId });

    const project = await recallProject(projectId);
    expect(project.status).toBe('closed_won');
    expect(project.closedAt).toBeTruthy();

    const satisfaction = await agent.recallByTags(['satisfaction']);
    const survey = satisfaction.find((r) => (r.value as Record<string, unknown>).projectId === projectId)!
      .value as Record<string, any>;
    expect(survey.score).toBeGreaterThanOrEqual(8);
    expect(survey.score).toBeLessThanOrEqual(10);
    expect(survey.customerCompany).toBe('Acme GmbH');
  });

  it('project closure is a silent no-op for an unknown project', async () => {
    await expect(runTask(agent, 'close-project', { projectId: 'PRJ-MISSING' })).resolves.toBeUndefined();
  });
});

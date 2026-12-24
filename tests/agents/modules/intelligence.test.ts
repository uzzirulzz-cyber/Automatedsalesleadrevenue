// tests/agents/modules/intelligence.test.ts — split from the former
// tests/agentsModules.test.ts (zero behavior change; test bodies moved
// verbatim). Covers:
//   server/agents/agent01-intelligence.ts
//   server/agents/agent02-development.ts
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
import { IntelligenceAgent } from '../../../server/agents/agent01-intelligence.ts';
import type { Lead } from '../../../server/agents/types.ts';
import { DevelopmentAgent } from '../../../server/agents/agent02-development.ts';

// ---------------------------------------------------------------------------
// Mock the NVIDIA AI surface (re-based path for this split module; same factory
// body, referencing the shared helpers mocks). BaseAgent.callNvidia delegates
// to ai.callNvidia; agent01 dynamically imports scoreAndEnrichLead. Both are
// replaced with programmable vi.fn mocks; the rest of the module keeps its
// real exports.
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

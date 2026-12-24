// tests/agents/modules/helpers.ts — shared header for the split agents-modules
// test files (intelligence, quotation, fulfillment). Extracted VERBATIM from
// the header of the former tests/agentsModules.test.ts; the aiMock vi.hoisted
// factory is exported so each test file's vi.mock('../../../server/ai.ts')
// registration can reference the same mock fns (vitest hoists vi.mock above
// imports, but the factories execute lazily on first import of the mocked
// module, so referencing these imported bindings works).
//
// WRITE-TESTS-ONLY artifact: no source files are modified. The agents are
// exercised through the protected BaseAgent.executeTask dispatch (never via
// start(), so no real intervals/timers are created). Every NVIDIA call is
// intercepted by mocking server/ai.ts (both the static `callNvidia` used by
// BaseAgent.nvidiaJson and the dynamically imported `scoreAndEnrichLead` used
// by agent01). MongoDB is kept unconfigured (MONGODB_URI stubbed empty) so
// queue/memory fall back to their in-memory implementations, and the
// workspace db runs against the per-worker PLAYBEAT_DATA_DIR from tests/setup.ts.
// globalThis.fetch is stubbed with a vi.fn that must never be called — any
// stray network attempt fails the suite.
import { vi } from 'vitest';
import type { AgentTask, Lead } from '../../../server/agents/types.ts';
import { loadDb, saveDb } from '../../../server/db.ts';
import { getAgentTasks } from '../../../server/agents/queue.ts';

// ---------------------------------------------------------------------------
// Mock the NVIDIA AI surface. BaseAgent.callNvidia delegates to ai.callNvidia;
// agent01 dynamically imports scoreAndEnrichLead. Both are replaced with
// programmable vi.fn mocks; the rest of the module keeps its real exports.
// ---------------------------------------------------------------------------
// export via plain consts (a vi.hoisted result cannot be exported; the
// hoisting was only needed when the mock lived in the test file itself).
export const aiMock = {
  callNvidia: vi.fn(),
  scoreAndEnrichLead: vi.fn(),
};

export const fetchMock = vi.fn();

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
export const runTask = (agent: unknown, type: string, payload: Record<string, unknown>) =>
  (agent as { executeTask(t: AgentTask): Promise<void> }).executeTask(makeTask(type, payload));

let leadSeq = 100;
export async function seedLead(overrides: Partial<Lead> = {}): Promise<Lead> {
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

export async function getLead(id: number): Promise<Lead | undefined> {
  return (await loadDb()).leads.find((l) => l.id === id);
}

// Queue assertions: the in-memory queue is module-scoped and shared across tests
// in this file, so always filter by the payload relevant to the current test.
export async function queuedFor(agentId: string, predicate: (t: AgentTask) => boolean): Promise<AgentTask[]> {
  const tasks = await getAgentTasks(agentId as AgentTask['agentId']);
  return tasks.filter(predicate);
}

export const nvidiaJsonOnce = (value: unknown) =>
  aiMock.callNvidia.mockResolvedValueOnce({ text: JSON.stringify(value) });
export const nvidiaErrorOnce = () =>
  aiMock.callNvidia.mockResolvedValueOnce({
    error: 'NVIDIA_API_KEY is not configured in Settings > Secrets.',
    statusCode: 503,
  });
export const nvidiaMalformedOnce = () => aiMock.callNvidia.mockResolvedValueOnce({ text: 'not-json{' });

export const day = (offsetDays: number) =>
  new Date(Date.now() + offsetDays * 86400000).toISOString().slice(0, 10);

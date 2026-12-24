// tests/agentsInfra.test.ts — hermetic unit tests for the DORMANT agent
// infrastructure in server/agents/ (base, memory, queue, registry,
// orchestration, index, types). WRITE-TESTS-ONLY artifact: no source files are
// modified. The modules stay disabled at runtime in app.ts, but are real
// source in scope for coverage.
//
// Hermetic strategy (house style, cf. tests/qatomStorefront.test.ts):
//   * vi.mock('mongodb')            — in-memory fake Mongo client/collections.
//   * vi.mock('../server/db.ts')    — settable fake loadDb/saveDb state, so the
//     orchestration tick and the five concrete agent classes never touch disk.
//   * vi.mock('../server/ai.ts')    — settable fake callNvidia responder.
//   * vi.stubEnv('MONGODB_URI','')  — in-memory fallback paths (default); mongo
//     persistence paths opt in per test by re-stubbing the env var.
//   * vi.useFakeTimers              — deterministic heartbeat/task-loop/orchestration
//     intervals; vi.resetModules() per test gives each test a fresh module graph
//     (registry sessions, queue arrays, memory maps are module-private state).
//   * vi.stubGlobal('require', ...) — orchestration.getAgentPipelineView calls
//     require('./registry.ts') at runtime; it is stubbed with the same-graph
//     registry module.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ---------------------------------------------------------------------------
// Module mocks (hoisted; apply file-wide)
// ---------------------------------------------------------------------------
const aiTest = vi.hoisted(() => {
  const calls: Array<{ messages: unknown; options: unknown }> = [];
  let responder: ((messages: any, options: any) => any) | null = null;
  return {
    calls,
    respond(fn: (messages: any, options: any) => any) {
      responder = fn;
    },
    async callNvidia(messages: any, options: any) {
      calls.push({ messages, options });
      if (responder) return responder(messages, options);
      return { error: 'NVIDIA_API_KEY is not configured in unit tests.', statusCode: 503 };
    },
    reset() {
      responder = null;
      calls.length = 0;
    },
  };
});
vi.mock('../server/ai.ts', () => ({ callNvidia: aiTest.callNvidia }));

const dbTest = vi.hoisted(() => {
  const impl = { state: { leads: [] as any[] } as any, failNextLoadDb: false };
  const calls: any[] = [];
  return {
    impl,
    calls,
    async loadDb() {
      calls.push({ op: 'loadDb' });
      if (impl.failNextLoadDb) {
        impl.failNextLoadDb = false;
        throw new Error('loadDb failed');
      }
      return impl.state;
    },
    async saveDb(state: any) {
      calls.push({ op: 'saveDb', state });
      return state;
    },
    async mutateCreateLead(state: any, _payload: any) {
      calls.push({ op: 'mutateCreateLead' });
      return { state: state ?? impl.state };
    },
    reset() {
      calls.length = 0;
      impl.state = { leads: [] };
      impl.failNextLoadDb = false;
    },
  };
});
vi.mock('../server/db.ts', () => ({
  loadDb: dbTest.loadDb,
  saveDb: dbTest.saveDb,
  mutateCreateLead: dbTest.mutateCreateLead,
}));

const mongoTest = vi.hoisted(() => {
  // Minimal filter evaluator: equality, $in, $lt, $regex(^prefix) — the exact
  // operators emitted by server/agents/memory.ts and queue.ts.
  function matches(doc: any, filter: any): boolean {
    if (!filter) return true;
    for (const [field, cond] of Object.entries(filter)) {
      if (cond !== null && typeof cond === 'object' && !Array.isArray(cond)) {
        for (const [op, operand] of Object.entries(cond)) {
          const value = doc[field];
          if (op === '$in') {
            // Mongo semantics: match when the scalar is in the operand list OR
            // the field is an array sharing any element with the operand list.
            const hit = Array.isArray(value)
              ? value.some((v: any) => operand.includes(v))
              : Array.isArray(operand) && operand.includes(value);
            if (!hit) return false;
          } else if (op === '$lt') {
            if (value === undefined || !(value < operand)) return false;
          } else if (op === '$regex') {
            const prefix = String(operand).replace(/^\^/, '');
            if (!(typeof value === 'string' && value.startsWith(prefix))) return false;
          } else {
            return false;
          }
        }
      } else if (doc[field] !== cond) {
        return false;
      }
    }
    return true;
  }

  class FakeCursor {
    private docs: any[];
    private filter: any;
    private sortSpec: Record<string, number> | null = null;
    private skipCount = 0;
    private limitCount = Infinity;
    constructor(filter: any, docs: any[]) {
      this.filter = filter;
      this.docs = docs;
    }
    sort(spec: any) {
      this.sortSpec = spec;
      return this;
    }
    skip(n: number) {
      this.skipCount = n;
      return this;
    }
    limit(n: number) {
      this.limitCount = n;
      return this;
    }
    private applied(): any[] {
      const out = this.docs.filter((d) => matches(d, this.filter));
      if (this.sortSpec) {
        const spec = Object.entries(this.sortSpec);
        out.sort((a, b) => {
          for (const [field, dir] of spec) {
            const av = a[field];
            const bv = b[field];
            if (av === bv) continue;
            const cmp = av < bv ? -1 : 1;
            return dir === 1 ? cmp : -cmp;
          }
          return 0;
        });
      }
      return out.slice(this.skipCount, this.skipCount + this.limitCount);
    }
    async toArray() {
      return this.applied();
    }
    async *[Symbol.asyncIterator]() {
      yield* this.applied();
    }
  }

  class FakeCollection {
    name: string;
    docs = new Map<string, any>();
    calls: any[] = [];
    constructor(name: string) {
      this.name = name;
    }
    private keyOf(doc: any) {
      return String(doc.id ?? doc._id ?? doc.taskId ?? `${this.name}-${Math.random()}`);
    }
    async createIndex() {
      return 'fake-index';
    }
    async insertOne(doc: any) {
      this.docs.set(this.keyOf(doc), { ...doc });
      this.calls.push({ op: 'insertOne', doc });
      return { acknowledged: true, insertedId: 'fake-inserted-id' };
    }
    async updateOne(filter: any, update: any, opts?: any) {
      if (flags.failNextUpdateOne) {
        flags.failNextUpdateOne = false;
        throw new Error('mongo update failed');
      }
      this.calls.push({ op: 'updateOne', filter, update, opts });
      for (const [, doc] of this.docs) {
        if (matches(doc, filter)) {
          Object.assign(doc, update.$set ?? {});
          return { acknowledged: true, matchedCount: 1, modifiedCount: 1, upsertedId: null };
        }
      }
      if (opts?.upsert) {
        const merged = { ...filter, ...(update.$set ?? {}) };
        this.docs.set(this.keyOf(merged), merged);
        return { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedId: 'fake-upsert-id' };
      }
      return { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedId: null };
    }
    async findOne(filter: any) {
      this.calls.push({ op: 'findOne', filter });
      for (const doc of this.docs.values()) {
        if (matches(doc, filter)) return { ...doc };
      }
      return null;
    }
    async deleteOne(filter: any) {
      this.calls.push({ op: 'deleteOne', filter });
      for (const [key, doc] of this.docs) {
        if (matches(doc, filter)) {
          this.docs.delete(key);
          return { acknowledged: true, deletedCount: 1 };
        }
      }
      return { acknowledged: true, deletedCount: 0 };
    }
    async deleteMany(filter: any) {
      if (flags.failNextDeleteMany) {
        flags.failNextDeleteMany = false;
        throw new Error('mongo delete failed');
      }
      this.calls.push({ op: 'deleteMany', filter });
      let deleted = 0;
      for (const [key, doc] of [...this.docs]) {
        if (matches(doc, filter)) {
          this.docs.delete(key);
          deleted++;
        }
      }
      return { acknowledged: true, deletedCount: deleted };
    }
    find(filter: any) {
      this.calls.push({ op: 'find', filter });
      return new FakeCursor(
        filter,
        [...this.docs.values()].map((d) => ({ ...d })),
      );
    }
  }

  const dbs: any[] = [];
  const flags = { failNextUpdateOne: false, failNextDeleteMany: false };
  class FakeMongoClient {
    uri: string;
    constructor(uri: string) {
      this.uri = uri;
    }
    async connect() {}
    async close() {}
    db() {
      const collections = new Map<string, any>();
      const fakeDb: any = {
        collections,
        collection(name: string) {
          let col = collections.get(name);
          if (!col) {
            col = new FakeCollection(name);
            collections.set(name, col);
          }
          return col;
        },
      };
      dbs.push(fakeDb);
      return fakeDb;
    }
  }
  return {
    matches,
    FakeCursor,
    FakeCollection,
    FakeMongoClient,
    dbs,
    flags,
    reset() {
      dbs.length = 0;
      flags.failNextUpdateOne = false;
      flags.failNextDeleteMany = false;
    },
  };
});
vi.mock('mongodb', () => ({ MongoClient: mongoTest.FakeMongoClient }));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Latest fake mongo db created by the mocked MongoClient. */
function fakeDb(): any {
  expect(mongoTest.dbs.length).toBeGreaterThan(0);
  return mongoTest.dbs[mongoTest.dbs.length - 1];
}

function fakeCollection(name: string): any {
  return fakeDb().collection(name);
}

/**
 * Fresh module graph for every test: registry sessions, queue arrays and
 * memory maps are module-private state, so each test re-imports clean modules.
 */
async function load() {
  vi.resetModules();
  const [types, registry, memory, queue, base, orchestration, index] = await Promise.all([
    import('../server/agents/types.ts'),
    import('../server/agents/registry.ts'),
    import('../server/agents/memory.ts'),
    import('../server/agents/queue.ts'),
    import('../server/agents/base.ts'),
    import('../server/agents/orchestration.ts'),
    import('../server/agents/index.ts'),
  ]);
  // Warm every registry function on each fresh graph so V8 block-coverage
  // granularity is identical across module instances (v8-to-istanbul merges
  // per-URL statements; missing warm-up makes straight-line statements in
  // rarely-called functions read as uncovered in the merged report).
  registry.registerAgent(PROBE);
  registry.unregisterAgent(PROBE);
  registry.getAgentSession(PROBE);
  registry.getAllAgentSessions();
  registry.updateAgentHeartbeat({
    agentId: PROBE,
    timestamp: new Date().toISOString(),
    status: 'healthy',
    tasksCompleted: 0,
    tasksFailed: 0,
    memoryUsageMb: 0,
    cpuUsagePct: 0,
  });
  registry.getAgentHeartbeat(PROBE);
  registry.getAllAgentHeartbeats();
  registry.recordAgentPerformance({
    agentId: PROBE,
    date: '2000-01-01',
    revenueUsd: 0,
    targetUsd: 0,
    leadsDiscovered: 0,
    leadsQualified: 0,
    opportunitiesCreated: 0,
    quotationsGenerated: 0,
    dealsClosed: 0,
    projectsDelivered: 0,
    avgResponseTimeMs: 0,
    errorRate: 0,
    uptimePct: 0,
  });
  registry.getAgentPerformance(PROBE, '2000-01-01');
  registry.getAgentPerformanceHistory(PROBE, 1);
  registry.getAgentCapabilities(PROBE);
  registry.isCapabilityAvailable(PROBE, 'probe-capability');
  registry.getOrchestrationConfig();
  registry.getActiveAgentCount();
  registry.getSystemHealth();
  return { types, registry, memory, queue, base, orchestration, index } as any;
}

const A1 = 'agent-01-intelligence';
const A2 = 'agent-02-development';
const A3 = 'agent-03-quotation';
const A4 = 'agent-04-negotiation';
const A5 = 'agent-05-fulfillment';
// Throwaway id used to warm every registry function on each fresh module
// graph (see load()). Never asserted on directly.
const PROBE = 'agent-99-probe' as any;

/** Minimal concrete BaseAgent subclass (base.ts is abstract). */
function makeTestAgent(
  baseMod: any,
  agentId: string,
  behavior: {
    onExecute?: (task: any) => Promise<void> | void;
    startShouldThrow?: () => boolean;
  } = {},
) {
  class TestAgent extends baseMod.BaseAgent {
    executed: any[] = [];
    startShouldThrow = false;
    constructor() {
      super(agentId);
    }
    async start(): Promise<void> {
      if (behavior.startShouldThrow?.() || (this as any).startShouldThrow) {
        throw new Error('start failed');
      }
      return super.start();
    }
    protected async executeTask(task: any): Promise<void> {
      this.executed.push(task);
      if (behavior.onExecute) await behavior.onExecute(task);
    }
  }
  return new TestAgent() as any;
}

let logSpy: any;
let warnSpy: any;
let errSpy: any;

beforeEach(() => {
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubEnv('MONGODB_URI', ''); // in-memory fallback by default; hermetic
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
  aiTest.reset();
  dbTest.reset();
  mongoTest.reset();
});

// ---------------------------------------------------------------------------
// types.ts — runtime exports (config tables, transition guard, capabilities)
// ---------------------------------------------------------------------------
describe('agents/types.ts', () => {
  it('defines AGENT_CONFIG for all five pipeline agents', async () => {
    const { types } = await load();
    expect(Object.keys(types.AGENT_CONFIG)).toEqual([A1, A2, A3, A4, A5]);
    for (const id of Object.keys(types.AGENT_CONFIG)) {
      expect(types.AGENT_CONFIG[id].dailyTargetUsd).toBe(1000);
      expect(types.AGENT_CONFIG[id].name).toBeTruthy();
      expect(types.AGENT_CONFIG[id].description).toBeTruthy();
    }
    expect(types.AGENT_CONFIG[A1].name).toBe('Global Business Intelligence & Prospecting');
    expect(types.AGENT_CONFIG[A5].name).toBe('Customer Success, Project Fulfillment & Handover');
  });

  it('canTransition validates legal pipeline stage moves', async () => {
    const { types } = await load();
    expect(types.canTransition('DISCOVERED', 'QUALIFIED')).toBe(true);
    expect(types.canTransition('DISCOVERED', 'DISQUALIFIED')).toBe(true);
    expect(types.canTransition('DISCOVERED', 'NEGOTIATION')).toBe(false);
    expect(types.canTransition('ON_HOLD', 'NEGOTIATION')).toBe(true);
    expect(types.canTransition('REFUND_REQUESTED', 'CLOSED_WON')).toBe(true);
    // Terminal stages have no outgoing transitions.
    expect(types.canTransition('CLOSED_WON', 'QUALIFIED')).toBe(false);
    expect(types.PIPELINE_TRANSITIONS['CLOSED_WON']).toEqual([]);
    expect(types.PIPELINE_TRANSITIONS['DISQUALIFIED']).toEqual([]);
    expect(types.PIPELINE_TRANSITIONS['CANCELLED']).toEqual([]);
    // Unknown from-stage falls back to false (optional-chaining branch).
    expect(types.canTransition('NOT_A_STAGE' as any, 'QUALIFIED')).toBe(false);
  });

  it('declares three capabilities per agent with tool/model requirements', async () => {
    const { types } = await load();
    for (const id of [A1, A2, A3, A4, A5]) {
      expect(types.AGENT_CAPABILITIES[id]).toHaveLength(3);
      for (const cap of types.AGENT_CAPABILITIES[id]) {
        expect(cap.name).toBeTruthy();
        expect(cap.description).toBeTruthy();
        expect(Array.isArray(cap.requiredTools)).toBe(true);
        expect(Array.isArray(cap.requiredModels)).toBe(true);
        expect(cap.maxConcurrency).toBeGreaterThan(0);
      }
    }
    expect(types.AGENT_CAPABILITIES[A1][0].name).toBe('global-prospecting');
    expect(types.AGENT_CAPABILITIES[A5][0].name).toBe('project-coordination');
  });

  it('ships the default orchestration config', async () => {
    const { types } = await load();
    expect(types.DEFAULT_ORCHESTRATION_CONFIG).toEqual({
      maxConcurrentTasks: 50,
      taskTimeoutMs: 300000,
      heartbeatIntervalMs: 30000,
      memoryRetentionDays: 90,
      autoRecoveryEnabled: true,
      escalationThreshold: 3,
    });
  });
});

// ---------------------------------------------------------------------------
// registry.ts — sessions, heartbeats, performance, health
// ---------------------------------------------------------------------------
describe('agents/registry.ts', () => {
  it('registerAgent creates a running session retrievable by id', async () => {
    const { registry } = await load();
    expect(registry.getSystemHealth()).toEqual({ healthy: 1, degraded: 0, unhealthy: 0, total: 1 }); // probe heartbeat
    const session = registry.registerAgent(A1);
    expect(session.id).toMatch(/^session-/);
    expect(session.agentId).toBe(A1);
    expect(session.status).toBe('running');
    expect(session.startedAt).toBeTruthy();
    expect(session.tasksProcessed).toBe(0);
    expect(session.revenueGenerated).toBe(0);
    expect(session.leadsProcessed).toBe(0);
    expect(registry.getAgentSession(A1)).toBe(session);
    expect(registry.getAllAgentSessions().filter((s: any) => s.agentId === A1)).toEqual([session]);
    expect(registry.getActiveAgentCount()).toBe(1);
  });

  it('re-registering an agent replaces its session entry', async () => {
    const { registry } = await load();
    const first = registry.registerAgent(A1);
    const second = registry.registerAgent(A1);
    expect(second).not.toBe(first);
    expect(registry.getAgentSession(A1)).toBe(second);
    expect(registry.getAllAgentSessions().filter((s: any) => s.agentId === A1)).toHaveLength(1);
  });

  it('unregisterAgent stamps endedAt/stopped status; unknown agents are a no-op', async () => {
    const { registry } = await load();
    registry.registerAgent(A1);
    registry.registerAgent(A2);
    registry.unregisterAgent(A2);
    expect(registry.getAgentSession(A2)!.status).toBe('stopped');
    expect(registry.getAgentSession(A2)!.endedAt).toBeTruthy();
    expect(registry.getActiveAgentCount()).toBe(1);
    expect(() => registry.unregisterAgent(A4)).not.toThrow();
    expect(registry.getAgentSession(A4)).toBeUndefined();
  });

  it('tracks heartbeats and computes system health', async () => {
    const { registry } = await load();
    const mk = (agentId: string, status: string) => ({
      agentId,
      timestamp: new Date().toISOString(),
      status,
      tasksCompleted: 1,
      tasksFailed: 0,
      memoryUsageMb: 12,
      cpuUsagePct: 3,
    });
    registry.updateAgentHeartbeat(mk(A1, 'healthy') as any);
    registry.updateAgentHeartbeat(mk(A2, 'degraded') as any);
    registry.updateAgentHeartbeat(mk(A3, 'unhealthy') as any);
    expect(registry.getAgentHeartbeat(A2)!.status).toBe('degraded');
    expect(registry.getAllAgentHeartbeats().filter((h: any) => h.agentId !== PROBE)).toHaveLength(3);
    expect(registry.getSystemHealth()).toEqual({ healthy: 2, degraded: 1, unhealthy: 1, total: 4 }); // includes probe
  });

  it('records daily performance and queries history with a cutoff window', async () => {
    const { registry } = await load();
    const mk = (agentId: string, date: string, revenue: number) => ({
      agentId,
      date,
      revenueUsd: revenue,
      targetUsd: 1000,
      leadsDiscovered: 1,
      leadsQualified: 1,
      opportunitiesCreated: 1,
      quotationsGenerated: 1,
      dealsClosed: 1,
      projectsDelivered: 1,
      avgResponseTimeMs: 100,
      errorRate: 0,
      uptimePct: 100,
    });
    const recent = new Date();
    const recentIso = recent.toISOString().slice(0, 10);
    const dayBefore = new Date(recent.getTime() - 86400000).toISOString().slice(0, 10);
    registry.recordAgentPerformance(mk(A1, '2019-01-01', 1) as any);
    registry.recordAgentPerformance(mk(A1, dayBefore, 2) as any);
    registry.recordAgentPerformance(mk(A1, recentIso, 3) as any);
    registry.recordAgentPerformance(mk(A2, recentIso, 4) as any);

    expect(registry.getAgentPerformance(A1, dayBefore)!.revenueUsd).toBe(2);
    expect(registry.getAgentPerformance(A1, '1999-09-09')).toBeUndefined();

    const history = registry.getAgentPerformanceHistory(A1, 30);
    expect(history.map((p: any) => p.date)).toEqual([dayBefore, recentIso]); // asc, old excluded
    expect(registry.getAgentPerformanceHistory(A2, 30)).toHaveLength(1);
    expect(registry.getAgentPerformanceHistory(A5, 30)).toEqual([]);
  });

  it('exposes capabilities and the default orchestration config', async () => {
    const { registry, types } = await load();
    expect(registry.getAgentCapabilities(A1).map((c: any) => c.name)).toEqual([
      'global-prospecting',
      'lead-scoring',
      'outreach-initiation',
    ]);
    expect(registry.isCapabilityAvailable(A1, 'lead-scoring')).toBe(true);
    expect(registry.isCapabilityAvailable(A1, 'warp-drive')).toBe(false);
    expect(registry.isCapabilityAvailable(A5, 'delivery-tracking')).toBe(true);
    expect(registry.getOrchestrationConfig()).toEqual(types.DEFAULT_ORCHESTRATION_CONFIG);
  });
});

// ---------------------------------------------------------------------------
// memory.ts — in-memory fallback store
// ---------------------------------------------------------------------------
describe('agents/memory.ts (in-memory fallback)', () => {
  it('setMemory/getMemory round-trips and overwrites by (agent, key)', async () => {
    const { memory } = await load();
    const id = await memory.setMemory(A1, 'k1', { v: 1 }, { tags: ['core'] });
    expect(id).toMatch(/^mem-/);
    expect(await memory.getMemory(A1, 'k1')).toEqual({ v: 1 });
    await memory.setMemory(A1, 'k1', { v: 2 });
    expect(await memory.getMemory(A1, 'k1')).toEqual({ v: 2 });
    expect(await memory.getMemory(A2, 'k1')).toBeNull(); // agent isolation
    const records = await memory.searchMemory(A1, { keyPrefix: 'k1' });
    expect(records).toHaveLength(1); // upsert semantics, no duplicate
    expect(records[0].value).toEqual({ v: 2 });
  });

  it('getMemory returns null for missing keys', async () => {
    const { memory } = await load();
    expect(await memory.getMemory(A1, 'nope')).toBeNull();
  });

  it('expired TTL records are lazily deleted on read and swept by cleanupExpiredMemory', async () => {
    const { memory } = await load();
    await memory.setMemory(A1, 'ttl-a', 'gone', { ttlDays: -1 }); // expiresAt in the past
    expect(await memory.getMemory(A1, 'ttl-a')).toBeNull(); // lazy delete path
    await memory.setMemory(A1, 'ttl-b', 'gone-too', { ttlDays: -1 });
    expect(await memory.cleanupExpiredMemory()).toBe(1); // sweep removes ttl-b
    expect(await memory.cleanupExpiredMemory()).toBe(0); // nothing left to sweep
    await memory.setMemory(A1, 'ttl-none', 'no-expiry');
    expect(await memory.getMemory(A1, 'ttl-none')).toBe('no-expiry'); // no expiresAt -> kept
  });

  it('deleteMemory removes records and reports whether anything was deleted', async () => {
    const { memory } = await load();
    await memory.setMemory(A1, 'k', 1);
    expect(await memory.deleteMemory(A1, 'k')).toBe(true);
    expect(await memory.deleteMemory(A1, 'k')).toBe(false);
    expect(await memory.getMemory(A1, 'k')).toBeNull();
  });

  it('searchMemory filters by tags and keyPrefix, paginates with offset/limit', async () => {
    const { memory } = await load();
    await memory.setMemory(A1, 'lead:1', 'l1', { tags: ['lead'] });
    await memory.setMemory(A1, 'lead:2', 'l2', { tags: ['lead', 'vip'] });
    await memory.setMemory(A1, 'note:1', 'n1', { tags: ['note'] });
    await memory.setMemory(A2, 'lead:1', 'other-agent', { tags: ['lead'] });

    expect((await memory.searchMemory(A1, { tags: ['vip'] })).map((r: any) => r.key)).toEqual(['lead:2']);
    expect((await memory.searchMemory(A1, { keyPrefix: 'note:' })).map((r: any) => r.key)).toEqual([
      'note:1',
    ]);
    expect((await memory.searchMemory(A1, { tags: ['lead'] })).map((r: any) => r.key).sort()).toEqual([
      'lead:1',
      'lead:2',
    ]);
    expect((await memory.searchMemory(A1, {})).map((r: any) => r.key).sort()).toEqual([
      'lead:1',
      'lead:2',
      'note:1',
    ]); // empty tags -> no filter
    expect(await memory.searchMemory(A1, { offset: 1, limit: 1 })).toHaveLength(1);
    expect(await memory.searchMemory(A1, { limit: 0 })).toEqual([]);
    expect((await memory.searchMemory(A2, {})).map((r: any) => r.key)).toEqual(['lead:1']);
  });

  it('getAgentMemoryStats reports count, size, oldest and newest', async () => {
    const { memory } = await load();
    await memory.setMemory(A1, 'a', { deep: { payload: 'x'.repeat(50) } });
    await memory.setMemory(A1, 'b', 'short');
    await memory.setMemory(A2, 'c', 'other');
    const stats = await memory.getAgentMemoryStats(A1);
    expect(stats.count).toBe(2);
    expect(stats.sizeBytes).toBeGreaterThan(0);
    expect(typeof stats.oldest).toBe('string');
    expect(typeof stats.newest).toBe('string');
    expect((await memory.getAgentMemoryStats(A3)).count).toBe(0);
    expect((await memory.getAgentMemoryStats(A3)).oldest).toBeNull();
  });

  it('evicts the oldest record when the in-memory store exceeds capacity', async () => {
    const { memory } = await load();
    await memory.setMemory(A1, 'k-0', 0);
    for (let i = 1; i <= 50_002; i++) {
      await memory.setMemory(A1, `k-${i}`, i); // MAX_MEMORY_RECORDS = 50000
    }
    expect(await memory.getMemory(A1, 'k-0')).toBeNull(); // oldest evicted (FIFO)
    expect(await memory.getMemory(A1, 'k-1')).toBeNull();
    expect(await memory.getMemory(A1, 'k-2')).toBeNull();
    expect(await memory.getMemory(A1, 'k-3')).toBe(3); // still within capacity
    expect(await memory.getMemory(A1, 'k-50002')).toBe(50_002); // newest kept
  });

  it('clearAgentMemory removes only the target agent records', async () => {
    const { memory } = await load();
    await memory.setMemory(A1, 'a', 1);
    await memory.setMemory(A1, 'b', 2);
    await memory.setMemory(A2, 'c', 3);
    expect(await memory.clearAgentMemory(A1)).toBe(2);
    expect(await memory.searchMemory(A1, {})).toEqual([]);
    expect((await memory.searchMemory(A2, {})).map((r: any) => r.key)).toEqual(['c']);
    expect(await memory.clearAgentMemory(A1)).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// memory.ts — mongo persistence path (mocked MongoClient)
// ---------------------------------------------------------------------------
describe('agents/memory.ts (mongo persistence)', () => {
  beforeEach(() => {
    vi.stubEnv('MONGODB_URI', 'mongodb://unit-test');
  });

  it('setMemory upserts into agent_memory; getMemory reads it back', async () => {
    const { memory } = await load();
    await memory.setMemory(A1, 'mk', 'mv', { ttlDays: 30, tags: ['t'] });
    const coll = fakeCollection('agent_memory');
    const updateCall = coll.calls.find((c: any) => c.op === 'updateOne');
    expect(updateCall.filter).toEqual({ agentId: A1, key: 'mk' });
    expect(updateCall.opts).toEqual({ upsert: true });
    expect(updateCall.update.$set.key).toBe('mk');
    expect(updateCall.update.$set.expiresAt).toBeTruthy();
    expect(await memory.getMemory(A1, 'mk')).toBe('mv');
    const findOneCall = coll.calls.find((c: any) => c.op === 'findOne');
    expect(findOneCall.filter).toEqual({ agentId: A1, key: 'mk' });
    // Second write with no ttl overwrites the same (agent, key) doc.
    await memory.setMemory(A1, 'mk', 'mv2');
    expect(coll.calls.filter((c: any) => c.op === 'updateOne')).toHaveLength(2);
    expect(await memory.getMemory(A1, 'mk')).toBe('mv2');
  });

  it('expired mongo records are deleted on read', async () => {
    const { memory } = await load();
    await memory.setMemory(A1, 'exp', 'v');
    const coll = fakeCollection('agent_memory');
    const stored = [...coll.docs.values()][0];
    stored.expiresAt = '2000-01-01T00:00:00.000Z';
    expect(await memory.getMemory(A1, 'exp')).toBeNull();
    expect(coll.calls.some((c: any) => c.op === 'deleteOne')).toBe(true);
    expect(await memory.getMemory(A1, 'exp')).toBeNull(); // already gone
  });

  it('deleteMemory reports deletedCount from mongo', async () => {
    const { memory } = await load();
    await memory.setMemory(A1, 'k', 1);
    expect(await memory.deleteMemory(A1, 'k')).toBe(true);
    expect(await memory.deleteMemory(A1, 'k')).toBe(false);
  });

  it('searchMemory issues tag/prefix queries with sort/skip/limit', async () => {
    const { memory } = await load();
    await memory.setMemory(A1, 'k1', 'v1', { tags: ['alpha'] });
    await memory.setMemory(A1, 'k2', 'v2', { tags: ['beta'] });
    await memory.setMemory(A2, 'k1', 'v3', { tags: ['alpha'] });

    const results = await memory.searchMemory(A1, { tags: ['alpha'], keyPrefix: 'k', limit: 10, offset: 0 });
    expect(results.map((r: any) => r.key)).toEqual(['k1']);
    const coll = fakeCollection('agent_memory');
    const findCall = coll.calls.filter((c: any) => c.op === 'find').at(-1);
    expect(findCall.filter).toEqual({ agentId: A1, tags: { $in: ['alpha'] }, key: { $regex: '^k' } });
    expect((await memory.searchMemory(A1, {})).map((r: any) => r.key).sort()).toEqual(['k1', 'k2']);
  });

  it('getAgentMemoryStats walks the mongo cursor', async () => {
    const { memory } = await load();
    await memory.setMemory(A1, 'a', 'x');
    await memory.setMemory(A1, 'b', 'y');
    const stats = await memory.getAgentMemoryStats(A1);
    expect(stats.count).toBe(2);
    expect(stats.sizeBytes).toBeGreaterThan(0);
    expect(stats.oldest).toBeTruthy();
    expect(stats.newest).toBeTruthy();
  });

  it('cleanupExpiredMemory issues deleteMany with $lt: now', async () => {
    const { memory } = await load();
    await memory.setMemory(A1, 'a', 'x', { ttlDays: 1 });
    const coll = fakeCollection('agent_memory');
    [...coll.docs.values()][0].expiresAt = '2000-01-01T00:00:00.000Z';
    expect(await memory.cleanupExpiredMemory()).toBe(1);
    const deleteManyCall = coll.calls.find((c: any) => c.op === 'deleteMany');
    expect(Object.keys(deleteManyCall.filter)).toEqual(['expiresAt']);
    expect(deleteManyCall.filter.expiresAt.$lt).toEqual(expect.any(String));
  });

  it('clearAgentMemory deletes all of the agent docs from mongo', async () => {
    const { memory } = await load();
    await memory.setMemory(A1, 'a', 1);
    await memory.setMemory(A1, 'b', 2);
    await memory.setMemory(A2, 'c', 3);
    expect(await memory.clearAgentMemory(A1)).toBe(2);
    const coll = fakeCollection('agent_memory');
    const deleteManyCall = coll.calls.filter((c: any) => c.op === 'deleteMany').at(-1);
    expect(deleteManyCall.filter).toEqual({ agentId: A1 });
    expect(await memory.getMemory(A1, 'a')).toBeNull();
    expect(await memory.getMemory(A2, 'c')).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// queue.ts — in-memory fallback queue
// ---------------------------------------------------------------------------
describe('agents/queue.ts (in-memory fallback)', () => {
  it('enqueueTask stores defaults and records a created event', async () => {
    const { queue } = await load();
    const id = await queue.enqueueTask(A1, 'discover', { q: 'x' });
    expect(id).toMatch(/^task-/);
    const task = await queue.getTask(id);
    expect(task).toMatchObject({
      id,
      agentId: A1,
      type: 'discover',
      payload: { q: 'x' },
      priority: 5,
      status: 'pending',
      retryCount: 0,
      maxRetries: 3,
    });
    expect(task.createdAt).toBeTruthy();
    expect(task.dependsOn).toBeUndefined();
    const events = await queue.getTaskEvents(id);
    expect(events.map((e: any) => e.type)).toEqual(['created']);
    expect(events[0].details).toEqual({ type: 'discover', priority: 5 });
  });

  it('dequeueTask returns the highest priority pending task first and marks it running', async () => {
    const { queue } = await load();
    await queue.enqueueTask(A1, 'low', {}, { priority: 1 });
    const highId = await queue.enqueueTask(A1, 'high', {}, { priority: 9 });
    await queue.enqueueTask(A1, 'mid', {}, { priority: 5 });

    const high = await queue.dequeueTask(A1);
    expect(high.id).toBe(highId);
    expect((await queue.getTask(highId)).status).toBe('running');
    expect((await queue.getTask(highId)).startedAt).toBeTruthy();

    expect((await queue.dequeueTask(A1))!.type).toBe('mid');
    expect((await queue.dequeueTask(A1))!.type).toBe('low');
    expect(await queue.dequeueTask(A1)).toBeNull(); // drained
  });

  it('dequeueTask only serves the requesting agent', async () => {
    const { queue } = await load();
    await queue.enqueueTask(A1, 'discover', {});
    expect(await queue.dequeueTask(A2)).toBeNull();
  });

  it('dependency-gated tasks wait for their dependencies to complete', async () => {
    const { queue } = await load();
    const firstId = await queue.enqueueTask(A1, 'first', {});
    await queue.enqueueTask(A1, 'second', {}, { dependsOn: [firstId] });

    const first = await queue.dequeueTask(A1);
    expect(first.id).toBe(firstId);
    expect(await queue.dequeueTask(A1)).toBeNull(); // second is blocked

    await queue.completeTask(firstId, A1, { ok: true });
    const second = await queue.dequeueTask(A1);
    expect(second.type).toBe('second');
  });

  it('completeTask marks completed with result and records the event', async () => {
    const { queue } = await load();
    const id = await queue.enqueueTask(A1, 'job', {});
    await queue.completeTask(id, A1, { done: true });
    const task = await queue.getTask(id);
    expect(task.status).toBe('completed');
    expect(task.completedAt).toBeTruthy();
    expect(task.result).toEqual({ done: true });
    const events = await queue.getTaskEvents(id);
    expect(events.map((e: any) => e.type)).toEqual(['completed', 'created']); // newest first
  });

  it('failTask requeues until maxRetries is exhausted, then fails terminally', async () => {
    const { queue } = await load();
    const id = await queue.enqueueTask(A1, 'flaky', {}, { maxRetries: 2 });
    let task = await queue.dequeueTask(A1);
    expect(task!.id).toBe(id);

    await queue.failTask(id, A1, 'boom once');
    task = await queue.getTask(id);
    expect(task.status).toBe('pending');
    expect(task.retryCount).toBe(1);
    expect(task.error).toBe('boom once');
    expect((await queue.getTaskEvents(id))[0].type).toBe('retry');

    await queue.dequeueTask(A1); // re-dequeued as pending
    await queue.failTask(id, A1, 'boom twice');
    task = await queue.getTask(id);
    expect(task.status).toBe('failed');
    expect(task.retryCount).toBe(2);
    expect(task.completedAt).toBeTruthy();
    expect((await queue.getTaskEvents(id))[0].type).toBe('failed');
    expect(await queue.dequeueTask(A1)).toBeNull(); // failed tasks are not re-served
  });

  it('failTask on an unknown task is a no-op', async () => {
    const { queue } = await load();
    await expect(queue.failTask('task-missing', A1, 'x')).resolves.toBeUndefined();
  });

  it('cancelTask marks cancelled and emits an event even for unknown tasks', async () => {
    const { queue } = await load();
    const id = await queue.enqueueTask(A1, 'job', {});
    await queue.cancelTask(id, A1);
    expect((await queue.getTask(id)).status).toBe('cancelled');
    expect((await queue.getTask(id)).completedAt).toBeTruthy();
    expect((await queue.getTaskEvents(id))[0].type).toBe('cancelled');

    await queue.cancelTask('task-missing', A1);
    expect((await queue.getTaskEvents('task-missing')).map((e: any) => e.type)).toEqual(['cancelled']);
  });

  it('getTaskEvents honors the limit', async () => {
    const { queue } = await load();
    const id = await queue.enqueueTask(A1, 'job', {});
    await queue.dequeueTask(A1);
    await queue.completeTask(id, A1);
    expect((await queue.getTaskEvents(id)).map((e: any) => e.type)).toEqual([
      'completed',
      'started',
      'created',
    ]);
    expect((await queue.getTaskEvents(id, 1)).map((e: any) => e.type)).toEqual(['completed']);
  });

  it('caps the in-memory event log at 10000 entries', async () => {
    const { queue } = await load();
    // cancelTask on an unknown id still records an event, so use it to flood
    // MEMORY_EVENTS past MAX_MEMORY_EVENTS and verify the trim.
    for (let i = 0; i < 10_001; i++) {
      await queue.cancelTask('task-x', A1);
    }
    const events = await queue.getAgentTaskEvents(A1, 1);
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('cancelled');
    // The newest event survives the trim; total per-agent history stays capped.
    expect(await queue.getAgentTaskEvents(A2, 20_000)).toEqual([]);
  });

  it('getAgentTasks filters by status, limits, and lists newest first', async () => {
    const { queue } = await load();
    const t1 = await queue.enqueueTask(A1, 'a', {}, { priority: 1 });
    const t2 = await queue.enqueueTask(A1, 'b', {}, { priority: 1 });
    const t3 = await queue.enqueueTask(A1, 'c', {}, { priority: 1 });
    await queue.enqueueTask(A2, 'd', {});
    await queue.completeTask(t1, A1);

    expect((await queue.getAgentTasks(A1)).map((t: any) => t.id)).toEqual([t3, t2, t1]); // reversed insertion
    expect((await queue.getAgentTasks(A1, 'completed')).map((t: any) => t.id)).toEqual([t1]);
    expect((await queue.getAgentTasks(A1, undefined, 2)).map((t: any) => t.id)).toEqual([t3, t2]);
    expect((await queue.getAgentTasks(A2)).map((t: any) => t.type)).toEqual(['d']);
  });

  it('getAgentTaskEvents filters events per agent', async () => {
    const { queue } = await load();
    await queue.enqueueTask(A1, 'a', {});
    await queue.enqueueTask(A2, 'b', {});
    const aEvents = await queue.getAgentTaskEvents(A1);
    expect(aEvents).toHaveLength(1);
    expect(aEvents[0].agentId).toBe(A1);
    expect(await queue.getAgentTaskEvents(A3, 100)).toEqual([]);
  });

  it('getQueueStats counts statuses per agent and globally', async () => {
    const { queue } = await load();
    await queue.enqueueTask(A1, 'a', {});
    const t2 = await queue.enqueueTask(A1, 'b', {});
    await queue.enqueueTask(A1, 'c', {});
    await queue.enqueueTask(A2, 'd', {});
    await queue.dequeueTask(A1); // t1 running
    await queue.completeTask(t2, A1);

    expect(await queue.getQueueStats(A1)).toEqual({
      pending: 1,
      running: 1,
      completed: 1,
      failed: 0,
      cancelled: 0,
    });
    expect(await queue.getQueueStats(A2)).toEqual({
      pending: 1,
      running: 0,
      completed: 0,
      failed: 0,
      cancelled: 0,
    });
    expect(await queue.getQueueStats()).toEqual({
      pending: 2,
      running: 1,
      completed: 1,
      failed: 0,
      cancelled: 0,
    });
  });
});

// ---------------------------------------------------------------------------
// queue.ts — mongo persistence path (mocked MongoClient)
// ---------------------------------------------------------------------------
describe('agents/queue.ts (mongo persistence)', () => {
  beforeEach(() => {
    vi.stubEnv('MONGODB_URI', 'mongodb://unit-test');
  });

  it('enqueueTask inserts into agent_tasks and records events in agent_task_events', async () => {
    const { queue } = await load();
    const id = await queue.enqueueTask(
      A1,
      'discover',
      { q: 'x' },
      { priority: 7, maxRetries: 2, dependsOn: ['dep-1'] },
    );
    const tasks = fakeCollection('agent_tasks');
    const insertCall = tasks.calls.find((c: any) => c.op === 'insertOne');
    expect(insertCall.doc).toMatchObject({
      id,
      agentId: A1,
      type: 'discover',
      payload: { q: 'x' },
      priority: 7,
      status: 'pending',
      maxRetries: 2,
      dependsOn: ['dep-1'],
    });
    const events = fakeCollection('agent_task_events');
    const eventCall = events.calls.find((c: any) => c.op === 'insertOne');
    expect(eventCall.doc).toMatchObject({ taskId: id, agentId: A1, type: 'created' });
    expect(eventCall.doc.id).toMatch(/^evt-/);
  });

  it('dequeueTask picks highest priority pending task, marks it running, logs started', async () => {
    const { queue } = await load();
    const lowId = await queue.enqueueTask(A1, 'low', {}, { priority: 2 });
    const highId = await queue.enqueueTask(A1, 'high', {}, { priority: 8 });

    const high = await queue.dequeueTask(A1);
    expect(high.id).toBe(highId);
    expect(high.priority).toBe(8);

    const tasks = fakeCollection('agent_tasks');
    const updateCall = tasks.calls.find((c: any) => c.op === 'updateOne');
    expect(updateCall.filter).toEqual({ id: highId });
    expect(updateCall.update.$set.status).toBe('running');
    expect(updateCall.update.$set.startedAt).toBeTruthy();
    const events = fakeCollection('agent_task_events');
    expect(events.calls.some((c: any) => c.op === 'insertOne' && c.doc.type === 'started')).toBe(true);

    expect((await queue.getTask(highId)).status).toBe('running');
    expect((await queue.getTask(lowId)).status).toBe('pending');
    // Drain the low-priority task too, then nothing is left.
    expect((await queue.dequeueTask(A1))!.id).toBe(lowId);
    expect(await queue.dequeueTask(A1)).toBeNull();
  });

  it('dequeueTask skips tasks whose mongo dependencies are not completed', async () => {
    const { queue } = await load();
    const firstId = await queue.enqueueTask(A1, 'first', {});
    const secondId = await queue.enqueueTask(A1, 'second', {}, { dependsOn: [firstId] });

    const first = await queue.dequeueTask(A1);
    expect(first.id).toBe(firstId);
    expect(await queue.dequeueTask(A1)).toBeNull(); // first is running, not completed
    const tasks = fakeCollection('agent_tasks');
    const depFind = tasks.calls.filter((c: any) => c.op === 'find').at(-1);
    expect(depFind.filter).toEqual({ id: { $in: [firstId] } });
    await queue.completeTask(firstId, A1);
    const second = await queue.dequeueTask(A1);
    expect(second.id).toBe(secondId);
  });

  it('completeTask updates the mongo doc to completed', async () => {
    const { queue } = await load();
    const id = await queue.enqueueTask(A1, 'job', {});
    await queue.completeTask(id, A1, { ok: 1 });
    const tasks = fakeCollection('agent_tasks');
    const updateCall = tasks.calls.filter((c: any) => c.op === 'updateOne').at(-1);
    expect(updateCall.filter).toEqual({ id });
    expect(updateCall.update.$set.status).toBe('completed');
    expect(updateCall.update.$set.result).toEqual({ ok: 1 });
    expect((await queue.getTask(id)).status).toBe('completed');
  });

  it('failTask retries in mongo, then fails terminally; unknown ids return early', async () => {
    const { queue } = await load();
    const retryId = await queue.enqueueTask(A1, 'retry-me', {}, { maxRetries: 3 });
    await queue.dequeueTask(A1);
    await queue.failTask(retryId, A1, 'soft failure');
    const tasks = fakeCollection('agent_tasks');
    let updateCall = tasks.calls.filter((c: any) => c.op === 'updateOne').at(-1);
    expect(updateCall.update.$set).toMatchObject({ status: 'pending', retryCount: 1, error: 'soft failure' });

    const failId = await queue.enqueueTask(A1, 'fail-me', {}, { maxRetries: 1 });
    await queue.dequeueTask(A1);
    await queue.failTask(failId, A1, 'hard failure');
    updateCall = tasks.calls.filter((c: any) => c.op === 'updateOne').at(-1);
    expect(updateCall.update.$set).toMatchObject({ status: 'failed', retryCount: 1, error: 'hard failure' });
    const events = fakeCollection('agent_task_events');
    expect(events.calls.some((c: any) => c.op === 'insertOne' && c.doc.type === 'failed')).toBe(true);
    expect(events.calls.some((c: any) => c.op === 'insertOne' && c.doc.type === 'retry')).toBe(true);

    // Unknown id: findOne returns null -> early return, no update.
    const updateCountBefore = tasks.calls.filter((c: any) => c.op === 'updateOne').length;
    await expect(queue.failTask('task-missing', A1, 'x')).resolves.toBeUndefined();
    expect(tasks.calls.filter((c: any) => c.op === 'updateOne')).toHaveLength(updateCountBefore);
  });

  it('cancelTask updates mongo to cancelled', async () => {
    const { queue } = await load();
    const id = await queue.enqueueTask(A1, 'job', {});
    await queue.cancelTask(id, A1);
    const tasks = fakeCollection('agent_tasks');
    const updateCall = tasks.calls.filter((c: any) => c.op === 'updateOne').at(-1);
    expect(updateCall.update.$set.status).toBe('cancelled');
    expect((await queue.getTask(id)).status).toBe('cancelled');
  });

  it('getTask and getAgentTasks query mongo with findOne/find', async () => {
    const { queue } = await load();
    const t1 = await queue.enqueueTask(A1, 'a', {});
    await queue.enqueueTask(A1, 'b', {});
    await queue.enqueueTask(A2, 'c', {});

    const task = await queue.getTask(t1);
    expect(task.id).toBe(t1);
    const tasks = fakeCollection('agent_tasks');
    expect(tasks.calls.some((c: any) => c.op === 'findOne' && c.filter.id === t1)).toBe(true);

    const agentTasks = await queue.getAgentTasks(A1, 'pending');
    // createdAt ties keep stable insertion order, so assert membership only.
    expect(agentTasks.map((t: any) => t.type).sort()).toEqual(['a', 'b']);
    const findCall = tasks.calls.filter((c: any) => c.op === 'find').at(-1);
    expect(findCall.filter).toEqual({ agentId: A1, status: 'pending' });
  });

  it('getTaskEvents and getAgentTaskEvents query the events collection', async () => {
    const { queue } = await load();
    const t1 = await queue.enqueueTask(A1, 'a', {});
    await queue.enqueueTask(A2, 'b', {});
    await queue.dequeueTask(A1);

    const events = fakeCollection('agent_task_events');
    const taskEvents = await queue.getTaskEvents(t1);
    // Timestamp ties keep stable insertion order, so assert membership only.
    expect(taskEvents.map((e: any) => e.type).sort()).toEqual(['created', 'started']);
    expect(events.calls.some((c: any) => c.op === 'find' && c.filter.taskId === t1)).toBe(true);

    const agentEvents = await queue.getAgentTaskEvents(A1);
    expect(agentEvents.every((e: any) => e.agentId === A1)).toBe(true);
    expect(events.calls.some((c: any) => c.op === 'find' && c.filter.agentId === A1)).toBe(true);
  });

  it('getQueueStats iterates the mongo cursor per agent and globally', async () => {
    const { queue } = await load();
    const t1 = await queue.enqueueTask(A1, 'a', {});
    await queue.enqueueTask(A1, 'b', {});
    await queue.enqueueTask(A2, 'c', {});
    await queue.dequeueTask(A1);
    await queue.completeTask(t1, A1);

    expect(await queue.getQueueStats(A1)).toEqual({
      pending: 1,
      running: 0,
      completed: 1,
      failed: 0,
      cancelled: 0,
    });
    expect(await queue.getQueueStats()).toEqual({
      pending: 2,
      running: 0,
      completed: 1,
      failed: 0,
      cancelled: 0,
    });
  });
});

// ---------------------------------------------------------------------------
// base.ts — abstract agent lifecycle (fake timers)
// ---------------------------------------------------------------------------
describe('agents/base.ts', () => {
  it('start registers a session and emits heartbeats; stop tears down', async () => {
    const mods = await load();
    vi.useFakeTimers();
    const agent = makeTestAgent(mods.base, A1);
    expect(agent.agentId).toBe(A1);
    expect(agent.isRunning).toBe(false);
    expect(agent.getStats().session).toBeNull(); // no session before start

    await agent.start();
    expect(agent.isRunning).toBe(true);
    const session = mods.registry.getAgentSession(A1);
    expect(session.status).toBe('running');
    expect(logSpy).toHaveBeenCalledWith('[agent-01-intelligence] Agent started');

    await vi.advanceTimersByTimeAsync(30_000); // heartbeat interval
    const heartbeat = mods.registry.getAgentHeartbeat(A1);
    expect(heartbeat).toMatchObject({
      agentId: A1,
      status: 'healthy',
      tasksCompleted: 0,
      tasksFailed: 0,
      lastError: undefined,
    });
    expect(heartbeat.timestamp).toBeTruthy();
    expect(heartbeat.memoryUsageMb).toBeGreaterThanOrEqual(0);

    await agent.stop();
    expect(agent.isRunning).toBe(false);
    expect(mods.registry.getAgentSession(A1).status).toBe('stopped');
    expect(logSpy).toHaveBeenCalledWith('[agent-01-intelligence] Agent stopped');
  });

  it('start/stop are idempotent', async () => {
    const mods = await load();
    vi.useFakeTimers();
    const agent = makeTestAgent(mods.base, A1);
    await agent.start();
    await agent.start(); // second start is a no-op
    expect(logSpy.mock.calls.filter((c: any) => String(c[0]).includes('Agent started'))).toHaveLength(1);

    await agent.stop();
    await agent.stop(); // second stop is a no-op
    expect(logSpy.mock.calls.filter((c: any) => String(c[0]).includes('Agent stopped'))).toHaveLength(1);
  });

  it('heartbeat reports degraded status when the agent has a lastError', async () => {
    const mods = await load();
    vi.useFakeTimers();
    const agent = makeTestAgent(mods.base, A1);
    await agent.start();
    (agent as any).lastError = 'something went wrong';
    await vi.advanceTimersByTimeAsync(30_000);
    expect(mods.registry.getAgentHeartbeat(A1)).toMatchObject({
      status: 'degraded',
      lastError: 'something went wrong',
    });
    await agent.stop();
  });

  it('the task loop dequeues, executes, and completes tasks', async () => {
    const mods = await load();
    vi.useFakeTimers();
    const agent = makeTestAgent(mods.base, A1);
    await agent.start();
    const taskId = await agent.enqueue('do-work', { n: 1 }, 7);

    await vi.advanceTimersByTimeAsync(5_000); // task loop interval
    expect(agent.executed).toHaveLength(1);
    expect(agent.executed[0].type).toBe('do-work');
    const task = await mods.queue.getTask(taskId);
    expect(task.status).toBe('completed');
    expect(task.result).toEqual({ durationMs: expect.any(Number) });
    expect(agent.getStats().tasksCompleted).toBe(1);
    expect(agent.getStats().lastError).toBeUndefined();
    await agent.stop();
  });

  it('the task loop records failures, requeues, and clears lastError on success', async () => {
    const mods = await load();
    vi.useFakeTimers();
    let attempts = 0;
    const agent = makeTestAgent(mods.base, A1, {
      onExecute: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('transient failure');
      },
    });
    await agent.start();
    const taskId = await agent.enqueue('flaky', {});

    await vi.advanceTimersByTimeAsync(5_000);
    expect(agent.getStats().tasksFailed).toBe(1);
    expect(agent.getStats().lastError).toBe('transient failure');
    const task = await mods.queue.getTask(taskId);
    expect(task.status).toBe('pending'); // requeued for retry
    expect(task.retryCount).toBe(1);
    expect(task.error).toBe('transient failure');

    await vi.advanceTimersByTimeAsync(5_000);
    expect(agent.getStats().tasksCompleted).toBe(1);
    expect(agent.getStats().lastError).toBeUndefined();
    expect((await mods.queue.getTask(taskId)).status).toBe('completed');
    await agent.stop();
  });

  it('task loop errors from the queue are caught, isolated, and recorded', async () => {
    vi.stubEnv('MONGODB_URI', 'mongodb://unit-test');
    mongoTest.flags.failNextUpdateOne = true;
    const mods = await load();
    vi.useFakeTimers();
    const agent = makeTestAgent(mods.base, A1);
    const id = await mods.queue.enqueueTask(A1, 'job', {}); // enqueue before arming the failure
    await agent.start();
    await vi.advanceTimersByTimeAsync(5_000); // dequeueTask hits the failing updateOne
    expect(errSpy).toHaveBeenCalledWith('[agent-01-intelligence] Task loop error:', 'mongo update failed');
    expect((agent as any).lastError).toBe('mongo update failed');
    expect((await mods.queue.getTask(id)).status).toBe('pending'); // dequeue aborted, still pending
    await agent.stop();
  });

  it('an empty queue leaves the loop idle without errors', async () => {
    const mods = await load();
    vi.useFakeTimers();
    const agent = makeTestAgent(mods.base, A1);
    await agent.start();
    await vi.advanceTimersByTimeAsync(20_000); // 4 empty loop ticks
    expect(agent.executed).toEqual([]);
    expect(agent.getStats().tasksCompleted).toBe(0);
    expect(agent.getStats().tasksFailed).toBe(0);
    await agent.stop();
  });

  it('getStats exposes session counters after start', async () => {
    const mods = await load();
    vi.useFakeTimers();
    const agent = makeTestAgent(mods.base, A1);
    await agent.start();
    const stats = agent.getStats();
    expect(stats.agentId).toBe(A1);
    expect(stats.running).toBe(true);
    expect(stats.session).toMatchObject({
      id: expect.any(String),
      startedAt: expect.any(String),
      tasksProcessed: 0,
      revenueGenerated: 0,
      leadsProcessed: 0,
    });
    await agent.stop();
  });

  it('remember/recall/recallByTags wrap the memory store', async () => {
    const mods = await load();
    const agent = makeTestAgent(mods.base, A1);
    await agent.remember('pref', { a: 1 }, 30, ['core']);
    expect(await agent.recall('pref')).toEqual({ a: 1 });
    expect(await agent.recall('missing')).toBeNull();
    const tagged = await agent.recallByTags(['core']);
    expect(tagged).toHaveLength(1);
    expect(tagged[0]).toEqual({ key: 'pref', value: { a: 1 }, updatedAt: expect.any(String) });
  });

  it('enqueue forwards priority/dependencies; getQueueStats proxies the queue', async () => {
    const mods = await load();
    const agent = makeTestAgent(mods.base, A1);
    const id = await agent.enqueue('task-type', {}, 9, ['dep-1']);
    const task = await mods.queue.getTask(id);
    expect(task.priority).toBe(9);
    expect(task.dependsOn).toEqual(['dep-1']);
    expect(task.agentId).toBe(A1);
    expect(await agent.getQueueStats()).toMatchObject({ pending: 1 });
  });

  it('callNvidia delegates to the AI module with the given options', async () => {
    const mods = await load();
    aiTest.respond(() => ({ text: 'inference output', statusCode: 200 }));
    const agent = makeTestAgent(mods.base, A1);
    const result = await (agent as any).callNvidia([{ role: 'user', content: 'hi' }], { maxTokens: 128 });
    expect(result).toEqual({ text: 'inference output', statusCode: 200 });
    expect(aiTest.calls).toHaveLength(1);
    expect(aiTest.calls[0].options).toEqual({ maxTokens: 128 });
    expect(aiTest.calls[0].messages).toEqual([{ role: 'user', content: 'hi' }]);
  });

  it('nvidiaJson parses valid JSON and returns null on error or invalid JSON', async () => {
    const mods = await load();
    const agent = makeTestAgent(mods.base, A1);

    aiTest.respond(() => ({ text: '{"answer": 42}' }));
    await expect((agent as any).nvidiaJson('sys', 'user')).resolves.toEqual({ answer: 42 });
    expect(aiTest.calls.at(-1)!.options).toEqual({ jsonMode: true, maxTokens: 8192, reasoningBudget: 4096 });
    expect(aiTest.calls.at(-1)!.messages).toEqual([
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'user' },
    ]);

    aiTest.respond(() => ({ error: 'boom', statusCode: 500 }));
    await expect((agent as any).nvidiaJson('sys', 'user')).resolves.toBeNull();

    aiTest.respond(() => ({ text: 'not json at all' }));
    await expect((agent as any).nvidiaJson('sys', 'user')).resolves.toBeNull();

    aiTest.respond(() => ({ text: '' }));
    await expect((agent as any).nvidiaJson('sys', 'user')).resolves.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// orchestration.ts — lifecycle, tick, health, recovery, status
// ---------------------------------------------------------------------------
describe('agents/orchestration.ts', () => {
  it('registers and looks up agent instances', async () => {
    const mods = await load();
    expect(mods.orchestration.getAgentInstance(A1)).toBeUndefined();
    const agent = makeTestAgent(mods.base, A1);
    mods.orchestration.registerAgentInstance(agent);
    expect(mods.orchestration.getAgentInstance(A1)).toBe(agent);
    expect(mods.orchestration.getAllAgentInstances()).toEqual([agent]);
  });

  it('startOrchestration starts all agents; stopOrchestration stops them', async () => {
    const mods = await load();
    vi.useFakeTimers();
    const a = makeTestAgent(mods.base, A1);
    const b = makeTestAgent(mods.base, A2);
    mods.orchestration.registerAgentInstance(a);
    mods.orchestration.registerAgentInstance(b);

    await mods.orchestration.startOrchestration();
    expect(a.isRunning).toBe(true);
    expect(b.isRunning).toBe(true);
    expect(logSpy).toHaveBeenCalledWith('[Orchestration] Started - all agents running');
    expect(mods.registry.getSystemHealth().total).toBe(1); // only the probe heartbeat

    const status = mods.orchestration.getOrchestrationStatus();
    expect(status.running).toBe(true);
    expect(status.agents).toHaveLength(2);
    expect(status.agents.map((x: any) => x.agentId)).toEqual([A1, A2]);
    expect(status.agents.every((x: any) => x.running === true)).toBe(true);
    expect(status.queueStats).toEqual({});

    await mods.orchestration.stopOrchestration();
    expect(a.isRunning).toBe(false);
    expect(b.isRunning).toBe(false);
    expect(mods.orchestration.getOrchestrationStatus().running).toBe(false);
    expect(logSpy).toHaveBeenCalledWith('[Orchestration] Stopped - all agents stopped');
  });

  it('startOrchestration is idempotent and stopOrchestration on a stopped system is a no-op', async () => {
    const mods = await load();
    vi.useFakeTimers();
    await expect(mods.orchestration.stopOrchestration()).resolves.toBeUndefined();
    await mods.orchestration.startOrchestration();
    await mods.orchestration.startOrchestration(); // already running -> early return
    expect(
      logSpy.mock.calls.filter((c: any) => String(c[0]).includes('Started - all agents running')),
    ).toHaveLength(1);
    await mods.orchestration.stopOrchestration();
  });

  it('a failing agent start rolls back started agents and rethrows', async () => {
    const mods = await load();
    vi.useFakeTimers();
    const good = makeTestAgent(mods.base, A1);
    const bad = makeTestAgent(mods.base, A2, { startShouldThrow: () => true });
    mods.orchestration.registerAgentInstance(good);
    mods.orchestration.registerAgentInstance(bad);

    await expect(mods.orchestration.startOrchestration()).rejects.toThrow('start failed');
    expect(good.isRunning).toBe(false); // rolled back
    expect(bad.isRunning).toBe(false);
    expect(mods.orchestration.getOrchestrationStatus().running).toBe(false);
    expect(mods.orchestration.getOrchestrationStatus().agents).toHaveLength(2); // instances stay registered
  });

  it('orchestration ticks hand leads off between pipeline agents', async () => {
    const mods = await load();
    dbTest.impl.state = {
      leads: [
        { id: 1, stage: 'New', score: 85 }, // qualifies for agent 02
        { id: 2, stage: 'New', score: 10 }, // below score threshold
        { id: 3, stage: 'Contacted', notes: 'requirements: web app' }, // qualifies for agent 03
        { id: 4, stage: 'Contacted', notes: 'just browsing' }, // no requirements captured
      ],
    };
    vi.useFakeTimers();
    await mods.orchestration.startOrchestration();
    await vi.advanceTimersByTimeAsync(30_000); // first orchestration tick

    const devTasks = await mods.queue.getAgentTasks(A2);
    expect(devTasks.map((t: any) => t.type)).toEqual(['engage-lead']);
    expect(devTasks[0].payload).toEqual({ leadId: 1, source: 'agent-01' });
    const quoteTasks = await mods.queue.getAgentTasks(A3);
    expect(quoteTasks.map((t: any) => t.type)).toEqual(['generate-quotation']);
    expect(quoteTasks[0].payload).toEqual({ leadId: 3, source: 'agent-02' });
    // Tick loads state for pipeline transitions and daily revenue metrics.
    expect(dbTest.calls.filter((c: any) => c.op === 'loadDb').length).toBeGreaterThanOrEqual(2);

    await mods.orchestration.stopOrchestration();
  });

  it('ticks warn about overloaded agents', async () => {
    const mods = await load();
    dbTest.impl.state = { leads: [] };
    vi.useFakeTimers();
    const agent = makeTestAgent(mods.base, A1);
    mods.orchestration.registerAgentInstance(agent);
    // 30 pending tasks: the agent's own 5s loop will consume 6 by the first
    // 30s tick, still leaving >20 pending for the rebalance check.
    for (let i = 0; i < 30; i++) {
      await mods.queue.enqueueTask(A1, 'noop', { i }, { priority: 1 });
    }
    await mods.orchestration.startOrchestration();
    await vi.advanceTimersByTimeAsync(30_000);
    const warnCalls = warnSpy.mock.calls.filter((c: any) => String(c[0]).includes('Overloaded agents'));
    expect(warnCalls).toHaveLength(1);
    expect(warnCalls[0][1]).toEqual([A1]);
    await mods.orchestration.stopOrchestration();
  });

  it('health checks auto-recover unhealthy agents', async () => {
    const mods = await load();
    vi.useFakeTimers();
    // Start with no registered instances so the agent under recovery has no
    // heartbeat interval of its own overwriting the unhealthy status.
    await mods.orchestration.startOrchestration();
    const agent = makeTestAgent(mods.base, A1);
    mods.orchestration.registerAgentInstance(agent);
    (agent as any).tasksFailed = 10;
    (agent as any).lastError = 'persistent failure';
    mods.registry.updateAgentHeartbeat({
      agentId: A1,
      timestamp: new Date().toISOString(),
      status: 'unhealthy',
      tasksCompleted: 0,
      tasksFailed: 10,
      memoryUsageMb: 1,
      cpuUsagePct: 0,
    });

    await vi.advanceTimersByTimeAsync(60_000); // health check fires
    expect(logSpy).toHaveBeenCalledWith('[Orchestration] Health: 1 healthy, 0 degraded, 1 unhealthy'); // includes probe heartbeat
    await vi.advanceTimersByTimeAsync(5_000); // recovery wait inside setTimeout
    expect(warnSpy).toHaveBeenCalledWith(
      '[Orchestration] Agent agent-01-intelligence unhealthy, attempting recovery...',
    );
    expect(logSpy).toHaveBeenCalledWith('[Orchestration] Agent agent-01-intelligence recovered');
    expect(agent.isRunning).toBe(true);
    expect(mods.registry.getAgentSession(A1).status).toBe('running');
    await mods.orchestration.stopOrchestration();
  });

  it('failed recovery is caught and logged without crashing the loop', async () => {
    const mods = await load();
    vi.useFakeTimers();
    await mods.orchestration.startOrchestration();
    const agent = makeTestAgent(mods.base, A1);
    mods.orchestration.registerAgentInstance(agent);
    (agent as any).tasksFailed = 10;
    (agent as any).lastError = 'persistent failure';
    mods.registry.updateAgentHeartbeat({
      agentId: A1,
      timestamp: new Date().toISOString(),
      status: 'unhealthy',
      tasksCompleted: 0,
      tasksFailed: 10,
      memoryUsageMb: 1,
      cpuUsagePct: 0,
    });
    (agent as any).startShouldThrow = true; // recovery start() will throw

    await vi.advanceTimersByTimeAsync(60_000);
    await vi.advanceTimersByTimeAsync(5_000);
    const errorCalls = errSpy.mock.calls.filter((c: any) =>
      String(c[0]).includes('Failed to recover agent-01-intelligence'),
    );
    expect(errorCalls).toHaveLength(1);
    expect(agent.isRunning).toBe(false);
    await mods.orchestration.stopOrchestration();
  });

  it('tick failures are caught and logged without stopping the loop', async () => {
    const mods = await load();
    dbTest.impl.failNextLoadDb = true;
    vi.useFakeTimers();
    await mods.orchestration.startOrchestration();
    await vi.advanceTimersByTimeAsync(30_000); // first tick -> loadDb rejects
    expect(errSpy.mock.calls.some((c: any) => String(c[0]).includes('Tick failed'))).toBe(true);
    await vi.advanceTimersByTimeAsync(30_000); // loop keeps running
    expect(logSpy.mock.calls.some((c: any) => String(c[0]).includes('Overloaded'))).toBe(false);
    await mods.orchestration.stopOrchestration();
  });

  it('memory cleanup failures are caught and logged', async () => {
    vi.stubEnv('MONGODB_URI', 'mongodb://unit-test');
    mongoTest.flags.failNextDeleteMany = true;
    const mods = await load();
    // Prime the mongo connection so the cleanup interval reaches deleteMany.
    await mods.memory.setMemory(A1, 'seed', 1);
    mongoTest.flags.failNextDeleteMany = true; // deleteMany is not called during seeding
    dbTest.impl.state = { leads: [] };
    vi.useFakeTimers();
    await mods.orchestration.startOrchestration();
    await vi.advanceTimersByTimeAsync(86_400_000); // 24h memory cleanup interval
    expect(errSpy.mock.calls.some((c: any) => String(c[0]).includes('Memory cleanup failed'))).toBe(true);
    await mods.orchestration.stopOrchestration();
  });

  it('getAgentPipelineView aggregates queue stats and session revenue', async () => {
    const mods = await load();
    vi.useFakeTimers();
    // orchestration.ts lazily calls require('./registry.ts') inside its private
    // getAgentSession helper. Intercept Node's CJS loader so the require
    // resolves to the same-graph registry module instead of loading a second,
    // sourcemap-less instance of registry.ts.
    const nodeModule: any = await import('node:module');
    const Mod: any = nodeModule.default ?? nodeModule;
    const originalLoad = Mod._load;
    Mod._load = function (request: string, ...rest: any[]) {
      if (request === './registry.ts') return mods.registry;
      return originalLoad.call(this, request, ...rest);
    };

    await mods.queue.enqueueTask(A1, 'a', {});
    const t2 = await mods.queue.enqueueTask(A1, 'b', {});
    await mods.queue.enqueueTask(A1, 'c', {});
    await mods.queue.dequeueTask(A1); // t1 running
    await mods.queue.completeTask(t2, A1);
    const session = mods.registry.registerAgent(A1);
    session.revenueGenerated = 123.45;

    try {
      const view = await mods.orchestration.getAgentPipelineView(A1);
      expect(view).toEqual({ currentTasks: 1, pendingTasks: 1, completedToday: 1, revenueToday: 123.45 });

      // Unregistered agents report zeros.
      expect(await mods.orchestration.getAgentPipelineView(A4)).toEqual({
        currentTasks: 0,
        pendingTasks: 0,
        completedToday: 0,
        revenueToday: 0,
      });
    } finally {
      Mod._load = originalLoad;
    }
  });

  it('createAllAgents constructs and registers the five pipeline agents', async () => {
    const mods = await load();
    const agents = mods.index.createAllAgents();
    expect(agents).toHaveLength(5);
    expect(agents.map((a: any) => a.agentId)).toEqual(mods.index.AGENT_IDS);
    expect(agents.map((a: any) => a.constructor.name)).toEqual([
      'IntelligenceAgent',
      'DevelopmentAgent',
      'QuotationAgent',
      'NegotiationAgent',
      'FulfillmentAgent',
    ]);
    for (const agent of agents) {
      expect(agent).toBeInstanceOf(mods.base.BaseAgent);
      expect(agent.isRunning).toBe(false);
      expect(agent.getStats().session).toBeNull(); // not started
    }
    // Instances are registered both locally and with the orchestrator.
    expect(mods.index.getAgentInstance(A3)).toBe(agents[2]);
    expect(mods.index.getAgentInstance(A5)).toBe(agents[4]);
    expect(mods.orchestration.getAllAgentInstances()).toEqual(agents);
    expect(mods.orchestration.getAgentInstance(A1)).toBe(agents[0]);
  });

  it('createAllAgents replaces instances on re-invocation', async () => {
    const mods = await load();
    const first = mods.index.createAllAgents();
    const second = mods.index.createAllAgents();
    expect(mods.index.getAgentInstance(A1)).toBe(second[0]);
    expect(mods.index.getAgentInstance(A1)).not.toBe(first[0]);
  });

  it('re-exports the orchestration controls, with startOrchestration mock-gated (B6)', async () => {
    const mods = await load();
    // stop/getOrchestrationStatus are re-exported verbatim…
    expect(mods.index.stopOrchestration).toBe(mods.orchestration.stopOrchestration);
    expect(mods.index.getOrchestrationStatus).toBe(mods.orchestration.getOrchestrationStatus);
    // …while startOrchestration is a guard wrapper that refuses to start the
    // simulated agent flows unless MOCK_MODE=true.
    expect(typeof mods.index.startOrchestration).toBe('function');
    expect(mods.index.startOrchestration).not.toBe(mods.orchestration.startOrchestration);
    await expect(mods.index.startOrchestration()).rejects.toThrow(/MOCK_MODE/);
  });

  it('AGENT_IDS lists the five agents in pipeline order', async () => {
    const mods = await load();
    expect(mods.index.AGENT_IDS).toEqual([A1, A2, A3, A4, A5]);
  });
});

// ---------------------------------------------------------------------------
// registry.ts — full-lifecycle bookkeeping (sessions, heartbeats, performance,
// health) exercised on the final module graph.
// ---------------------------------------------------------------------------
describe('agents/registry.ts (full lifecycle bookkeeping)', () => {
  it('supports an end-to-end agent bookkeeping session', async () => {
    const mods = await load();
    const { registry } = mods;

    const session = registry.registerAgent(A1);
    expect(session.id).toMatch(/^session-/);
    registry.registerAgent(A2);

    registry.updateAgentHeartbeat({
      agentId: A1,
      timestamp: new Date().toISOString(),
      status: 'unhealthy',
      tasksCompleted: 3,
      tasksFailed: 2,
      memoryUsageMb: 42,
      cpuUsagePct: 1,
      lastError: 'late failure',
    } as any);
    registry.updateAgentHeartbeat({
      agentId: A2,
      timestamp: new Date().toISOString(),
      status: 'healthy',
      tasksCompleted: 9,
      tasksFailed: 0,
      memoryUsageMb: 7,
      cpuUsagePct: 2,
    } as any);
    expect(registry.getAgentHeartbeat(A1)!.status).toBe('unhealthy');
    expect(registry.getAllAgentHeartbeats().filter((h: any) => h.agentId !== PROBE)).toHaveLength(2);
    expect(registry.getSystemHealth()).toEqual({ healthy: 2, degraded: 0, unhealthy: 1, total: 3 }); // includes probe

    const today = new Date().toISOString().slice(0, 10);
    registry.recordAgentPerformance({
      agentId: A1,
      date: today,
      revenueUsd: 750,
      targetUsd: 1000,
      leadsDiscovered: 12,
      leadsQualified: 5,
      opportunitiesCreated: 3,
      quotationsGenerated: 2,
      dealsClosed: 1,
      projectsDelivered: 0,
      avgResponseTimeMs: 900,
      errorRate: 0.02,
      uptimePct: 99.5,
    } as any);
    expect(registry.getAgentPerformance(A1, today)!.revenueUsd).toBe(750);
    expect(registry.getAgentPerformanceHistory(A1, 30)).toHaveLength(1);
    expect(registry.getAgentPerformanceHistory(A1, 30)[0].date).toBe(today);

    expect(registry.getAgentCapabilities(A2).length).toBe(3);
    expect(registry.isCapabilityAvailable(A2, 'discovery-conversations')).toBe(true);
    expect(registry.getOrchestrationConfig().maxConcurrentTasks).toBe(50);
    expect(registry.getActiveAgentCount()).toBe(2);

    registry.unregisterAgent(A1);
    registry.unregisterAgent(A2);
    expect(registry.getActiveAgentCount()).toBe(0);
    expect(registry.getAllAgentSessions().every((s: any) => s.status === 'stopped')).toBe(true);
    expect(registry.getAllAgentSessions().some((s: any) => s.agentId === PROBE)).toBe(true);
  });
});

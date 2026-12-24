// tests/agents/infra/infraHelpers.ts — shared fakes and helpers for the split
// agents-infra test modules (registry, memory, queue, base, orchestration).
// Extracted VERBATIM from the header of the former tests/agentsInfra.test.ts
// (the vi.hoisted factories become plain module constants here).
//
// Hermetic strategy (house style, cf. tests/qatomStorefront.test.ts):
//   * vi.mock('mongodb')            — in-memory fake Mongo client/collections.
//   * vi.mock('../../../server/db.ts') — settable fake loadDb/saveDb state, so the
//     orchestration tick and the five concrete agent classes never touch disk.
//   * vi.mock('../../../server/ai.ts') — settable fake callNvidia responder.
//   * vi.stubEnv('MONGODB_URI','')  — in-memory fallback paths (default); mongo
//     persistence paths opt in per test by re-stubbing the env var.
//   * vi.useFakeTimers              — deterministic heartbeat/task-loop/orchestration
//     intervals; vi.resetModules() per test gives each test a fresh module graph
//     (registry sessions, queue arrays, memory maps are module-private state).
//   * vi.stubGlobal('require', ...) — orchestration.getAgentPipelineView calls
//     require('./registry.ts') at runtime; it is stubbed with the same-graph
//     registry module.
//
// Each test file redeclares the three vi.mock(...) calls itself, with factory
// bodies referencing these exports (vitest hoists vi.mock above imports, but
// the factories execute lazily on first import of the mocked module).
import { expect, vi } from 'vitest';

export const aiTest = (() => {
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
})();

export const dbTest = (() => {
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
})();

export const mongoTest = (() => {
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
})();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Latest fake mongo db created by the mocked MongoClient. */
export function fakeDb(): any {
  expect(mongoTest.dbs.length).toBeGreaterThan(0);
  return mongoTest.dbs[mongoTest.dbs.length - 1];
}

export function fakeCollection(name: string): any {
  return fakeDb().collection(name);
}

/**
 * Fresh module graph for every test: registry sessions, queue arrays and
 * memory maps are module-private state, so each test re-imports clean modules.
 */
export async function load() {
  vi.resetModules();
  const [types, registry, memory, queue, base, orchestration, index] = await Promise.all([
    import('../../../server/agents/types.ts'),
    import('../../../server/agents/registry.ts'),
    import('../../../server/agents/memory.ts'),
    import('../../../server/agents/queue.ts'),
    import('../../../server/agents/base.ts'),
    import('../../../server/agents/orchestration.ts'),
    import('../../../server/agents/index.ts'),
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

export const A1 = 'agent-01-intelligence';
export const A2 = 'agent-02-development';
export const A3 = 'agent-03-quotation';
export const A4 = 'agent-04-negotiation';
export const A5 = 'agent-05-fulfillment';
// Throwaway id used to warm every registry function on each fresh module
// graph (see load()). Never asserted on directly.
export const PROBE = 'agent-99-probe' as any;

/** Minimal concrete BaseAgent subclass (base.ts is abstract). */
export function makeTestAgent(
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

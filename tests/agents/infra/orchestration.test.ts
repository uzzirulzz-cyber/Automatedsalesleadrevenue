// tests/agents/infra/orchestration.test.ts — split from tests/agentsInfra.test.ts
// (zero behavior change; test bodies moved verbatim). Covers:
//   * agents/orchestration.ts — lifecycle, tick, health, recovery, status.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { A1, A2, A3, A4, A5, aiTest, dbTest, load, makeTestAgent, mongoTest } from './infraHelpers.ts';

vi.mock('../../../server/ai.ts', () => ({ callNvidia: aiTest.callNvidia }));
vi.mock('../../../server/db.ts', () => ({
  loadDb: dbTest.loadDb,
  saveDb: dbTest.saveDb,
  mutateCreateLead: dbTest.mutateCreateLead,
}));
vi.mock('mongodb', () => ({ MongoClient: mongoTest.FakeMongoClient }));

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

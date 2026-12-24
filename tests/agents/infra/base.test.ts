// tests/agents/infra/base.test.ts — split from tests/agentsInfra.test.ts
// (zero behavior change; test bodies moved verbatim). Covers:
//   * agents/base.ts — abstract agent lifecycle (fake timers).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { A1, aiTest, dbTest, load, makeTestAgent, mongoTest } from './infraHelpers.ts';

vi.mock('../../../server/ai.ts', () => ({ callNvidia: aiTest.callNvidia }));
vi.mock('../../../server/db.ts', () => ({
  loadDb: dbTest.loadDb,
  saveDb: dbTest.saveDb,
  mutateCreateLead: dbTest.mutateCreateLead,
}));
vi.mock('mongodb', () => ({ MongoClient: mongoTest.FakeMongoClient }));

let logSpy: any;
let errSpy: any;

beforeEach(() => {
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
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

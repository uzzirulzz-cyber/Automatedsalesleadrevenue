// tests/agents/infra/queue.test.ts — split from tests/agentsInfra.test.ts
// (zero behavior change; test bodies moved verbatim). Covers:
//   * agents/queue.ts (in-memory fallback) — module-private arrays.
//   * agents/queue.ts (mongo persistence) — mocked MongoClient path.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { A1, A2, A3, aiTest, dbTest, fakeCollection, load, mongoTest } from './infraHelpers.ts';

vi.mock('../../../server/ai.ts', () => ({ callNvidia: aiTest.callNvidia }));
vi.mock('../../../server/db.ts', () => ({
  loadDb: dbTest.loadDb,
  saveDb: dbTest.saveDb,
  mutateCreateLead: dbTest.mutateCreateLead,
}));
vi.mock('mongodb', () => ({ MongoClient: mongoTest.FakeMongoClient }));

beforeEach(() => {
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

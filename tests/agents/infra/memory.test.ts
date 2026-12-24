// tests/agents/infra/memory.test.ts — split from tests/agentsInfra.test.ts
// (zero behavior change; test bodies moved verbatim). Covers:
//   * agents/memory.ts (in-memory fallback) — module-private maps.
//   * agents/memory.ts (mongo persistence) — mocked MongoClient path.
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

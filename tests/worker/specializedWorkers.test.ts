import { describe, expect, it, vi } from 'vitest';
import { runSpecializedWorkers } from '../../server/worker/specializedWorkers.ts';

describe('specialized sales workers', () => {
  it('runs all ten read-only checks when D1 is available', async () => {
    const first = vi.fn(async () => ({ count: 7 }));
    const env = { DB: { prepare: vi.fn(() => ({ first })) } };
    const results = await runSpecializedWorkers(env as never);

    expect(results).toHaveLength(10);
    expect(results.every((result) => result.status === 'ok')).toBe(true);
    expect(results.every((result) => Object.values(result.evidence)[0] === 7)).toBe(true);
    expect(first).toHaveBeenCalledTimes(10);
  });

  it('blocks every check when the D1 binding is missing', async () => {
    const results = await runSpecializedWorkers({} as never);

    expect(results).toHaveLength(10);
    expect(results.every((result) => result.status === 'blocked')).toBe(true);
  });

  it('reports unavailable tables without throwing', async () => {
    const env = {
      DB: {
        prepare: vi.fn(() => ({
          first: vi.fn(async () => {
            throw new Error('missing table');
          }),
        })),
      },
    };
    const results = await runSpecializedWorkers(env as never);

    expect(results).toHaveLength(10);
    expect(results.every((result) => result.status === 'blocked')).toBe(true);
    expect(results.every((result) => String(result.evidence.reason).includes('unavailable'))).toBe(true);
  });
});

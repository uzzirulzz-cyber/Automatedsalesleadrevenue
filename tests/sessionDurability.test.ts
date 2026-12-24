import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Durable OAuth session store (B3): sessions survive a process restart because
 * they are persisted under PLAYBEAT_DATA_DIR (tests/setup.ts isolates this to a
 * temp directory) rather than living in an in-process Map.
 */

async function freshStore() {
  vi.resetModules();
  const mod = await import('../server/auth/sessionStore.ts');
  return mod;
}

describe('durable session store', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('persists sessions across module reload (simulated restart)', async () => {
    const first = await freshStore();
    first.saveDurableSession('sid-restart-1', 'token-abc', null, ['openid']);
    expect(first.getDurableSession('sid-restart-1')?.accessToken).toBe('token-abc');
    first.flushDurableSessions(); // coalesced writes are flushed on demand

    // Fresh module instance reading the same file: session must survive.
    const second = await freshStore();
    const entry = second.getDurableSession('sid-restart-1');
    expect(entry).not.toBeNull();
    expect(entry?.accessToken).toBe('token-abc');
    expect(entry?.grantedScopes).toEqual(['openid']);
  });

  it('expires sessions past their TTL', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const store = await freshStore();
    store.saveDurableSession('sid-expire-1', 'tok', null, [], 60 * 60 * 1000);
    expect(store.getDurableSession('sid-expire-1')).not.toBeNull();
    vi.setSystemTime(new Date('2026-01-02T00:00:00Z'));
    expect(store.getDurableSession('sid-expire-1')).toBeNull();
  });

  it('deletes sessions explicitly (logout)', async () => {
    const store = await freshStore();
    store.saveDurableSession('sid-delete-1', 'tok', null, []);
    store.flushDurableSessions();
    store.deleteDurableSession('sid-delete-1');
    store.flushDurableSessions();
    expect(store.getDurableSession('sid-delete-1')).toBeNull();
    const second = await freshStore();
    expect(second.getDurableSession('sid-delete-1')).toBeNull();
  });
});

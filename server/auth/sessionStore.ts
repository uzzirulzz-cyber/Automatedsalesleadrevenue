// server/auth/sessionStore.ts — durable OAuth session store (audit blocker B3).
//
// The previous implementation kept sessions in a process-global Map: sessions
// were lost on every restart and could not be shared across replicas. This
// module keeps the same public API but backs it with DurableJsonMap, so
// sessions survive restarts (Node/Docker/Vercel persistent dirs) while the
// Worker entrypoint keeps its own KV/PIN-based layer untouched.

import { DurableJsonMap } from './durableStore.ts';
import type { OAuthUserProfile } from '../oauthHelpers.ts';

export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_SESSIONS = 5000;

export interface DurableSessionEntry {
  accessToken: string;
  grantedScopes: string[];
  user: OAuthUserProfile | null;
  createdAt: number;
  expiresAt: number;
}

const store = new DurableJsonMap<DurableSessionEntry>('oauth-sessions.json', {
  deferPersist: true,
});

function purge(): void {
  const now = Date.now();
  store.prune((entry) => entry.expiresAt <= now);
  while (store.size() >= MAX_SESSIONS) {
    // Evict the oldest surviving session.
    const entries = store.values();
    if (entries.length === 0) break;
    let oldest = entries[0];
    for (const entry of entries) {
      if (entry.expiresAt < oldest.expiresAt) oldest = entry;
    }
    // Oldest is identified by expiry; delete by scanning keys is not exposed,
    // so drop via prune of that exact expiry moment.
    const target = oldest;
    store.prune((entry) => entry === target);
  }
}

export function saveDurableSession(
  sessionId: string,
  accessToken: string,
  user: OAuthUserProfile | null,
  grantedScopes: string[] = [],
  ttlMs: number = SESSION_TTL_MS,
): void {
  purge();
  const now = Date.now();
  store.set(sessionId, {
    accessToken,
    grantedScopes,
    user,
    createdAt: now,
    expiresAt: now + ttlMs,
  });
}

export function getDurableSession(sessionId: string | undefined): DurableSessionEntry | null {
  if (!sessionId) return null;
  const entry = store.get(sessionId);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    store.delete(sessionId);
    return null;
  }
  return entry;
}

export function deleteDurableSession(sessionId: string | undefined): void {
  if (sessionId) store.delete(sessionId);
}

/** Test/ops helper: wipe persisted sessions. */
export function clearDurableSessions(): void {
  store.prune(() => true);
}

/** Force pending session writes to disk immediately (restart tests). */
export function flushDurableSessions(): void {
  store.flushSync();
}

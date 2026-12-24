import { issueAdminBearer } from './bearer.ts';
// server/auth/adminCredentials.ts — rotatable, expiring operator credentials
// (audit blocker B4).
//
// Replaces the single static ADMIN_TOKEN as the only machine credential:
//  - The legacy env ADMIN_TOKEN still works (timing-safe, raw compare) but is
//    treated as a never-exiring bootstrap credential that must be rotated out.
//  - New credentials are minted via POST /api/auth/admin-credentials as
//    per-principal, labelled, expiring tokens. Only a SHA-256 hash is stored;
//    the plaintext token is shown exactly once at creation time.
//  - Credentials can be revoked individually (DELETE /api/auth/admin-credentials/:id).
//
// Verification is fail-closed and timing-safe on the hash comparison.

import crypto from 'node:crypto';
import { DurableJsonMap } from './durableStore.ts';

export interface AdminCredentialRecord {
  id: string;
  label: string;
  tokenHash: string; // sha256 hex of the plaintext token
  createdAt: number;
  expiresAt: number;
  revokedAt: number | null;
  createdBy: string;
}

export interface AdminCredentialPublic {
  id: string;
  label: string;
  createdAt: number;
  expiresAt: number;
  revokedAt: number | null;
  createdBy: string;
}

const DEFAULT_TTL_DAYS = 30;
const MAX_ACTIVE_CREDENTIALS = 20;

const store = new DurableJsonMap<AdminCredentialRecord>('admin-credentials.json');

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function envAdminToken(): string {
  return (process.env['ADMIN_TOKEN'] || '').trim();
}

function isUsable(record: AdminCredentialRecord, now: number): boolean {
  return record.revokedAt === null && record.expiresAt > now;
}

export function createAdminCredential(
  label: string,
  createdBy: string,
  ttlDays: number = DEFAULT_TTL_DAYS,
): { record: AdminCredentialPublic; token: string } {
  const now = Date.now();
  // Revoke expired records so the store cannot grow unbounded.
  store.prune((record) => record.expiresAt <= now || record.revokedAt !== null);

  const active = store.values().filter((record) => isUsable(record, now));
  if (active.length >= MAX_ACTIVE_CREDENTIALS) {
    throw new Error(`Too many active admin credentials (max ${MAX_ACTIVE_CREDENTIALS}). Revoke one first.`);
  }

  const id = `adm_${crypto.randomBytes(8).toString('hex')}`;
  const token = issueAdminBearer();
  const ttlMs = Math.max(1, Math.floor(ttlDays)) * 24 * 60 * 60 * 1000;
  const record: AdminCredentialRecord = {
    id,
    label: label.slice(0, 120),
    tokenHash: sha256Hex(token),
    createdAt: now,
    expiresAt: now + ttlMs,
    revokedAt: null,
    createdBy,
  };
  store.set(id, record);
  const { tokenHash: _tokenHash, ...publicView } = record;
  return { record: publicView, token };
}

export function listAdminCredentials(): AdminCredentialPublic[] {
  return store
    .values()
    .map(({ tokenHash: _tokenHash, ...publicView }) => publicView)
    .sort((a, b) => b.createdAt - a.createdAt);
}

export function revokeAdminCredential(id: string): AdminCredentialPublic | null {
  const record = store.get(id);
  if (!record || record.revokedAt !== null) return null; // unknown or already revoked
  record.revokedAt = Date.now();
  store.set(id, record);
  const { tokenHash: _tokenHash, ...publicView } = record;
  return publicView;
}

/**
 * Verify a Bearer token against active admin credentials and the legacy env
 * ADMIN_TOKEN. Returns the credential id ("env:ADMIN_TOKEN" for the bootstrap
 * credential) or null.
 */
export function verifyAdminBearer(token: string | undefined): string | null {
  if (!token) return null;
  const trimmed = token.trim();
  if (!trimmed) return null;

  const envToken = envAdminToken();
  if (envToken && trimmed.length === envToken.length && timingSafeHexEqual(trimmed, envToken)) {
    return 'env:ADMIN_TOKEN';
  }

  const presentedHash = sha256Hex(trimmed);
  const now = Date.now();
  for (const record of store.values()) {
    if (!isUsable(record, now)) continue;
    if (timingSafeHexEqual(presentedHash, record.tokenHash)) {
      return record.id;
    }
  }
  return null;
}

/** Test/ops helper: wipe stored credentials. */
export function clearAdminCredentials(): void {
  store.prune(() => true);
}

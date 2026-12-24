import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearAdminCredentials,
  createAdminCredential,
  listAdminCredentials,
  revokeAdminCredential,
  verifyAdminBearer,
} from '../server/auth/adminCredentials.ts';

/**
 * Rotatable, expiring admin credentials (B4): hash-only storage, one-time
 * plaintext, revocation, expiry, and legacy env ADMIN_TOKEN fallback.
 */

describe('adminCredentials', () => {
  beforeEach(() => {
    clearAdminCredentials();
    vi.stubEnv('ADMIN_TOKEN', '');
  });

  afterEach(() => {
    clearAdminCredentials();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('mints a credential whose plaintext verifies and never persists', () => {
    const { record, token } = createAdminCredential('ops', 'test');
    expect(token).toMatch(/^pbadm_[a-f0-9]{64}$/);
    expect(record.revokedAt).toBeNull();
    expect(record.expiresAt).toBeGreaterThan(record.createdAt);
    expect(JSON.stringify(listAdminCredentials())).not.toContain(token);
    expect(verifyAdminBearer(token)).toBe(record.id);
    expect(verifyAdminBearer('pbadm_wrong')).toBeNull();
    expect(verifyAdminBearer(undefined)).toBeNull();
  });

  it('rejects credentials once expired', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const { record, token } = createAdminCredential('expiring', 'test', 1);
    expect(verifyAdminBearer(token)).toBe(record.id);
    vi.setSystemTime(new Date('2026-01-03T00:00:00Z')); // 2 days later
    expect(verifyAdminBearer(token)).toBeNull();
  });

  it('rejects revoked credentials', () => {
    const { record, token } = createAdminCredential('revoke-me', 'test');
    expect(verifyAdminBearer(token)).toBe(record.id);
    const revoked = revokeAdminCredential(record.id);
    expect(revoked?.revokedAt).not.toBeNull();
    expect(verifyAdminBearer(token)).toBeNull();
    expect(revokeAdminCredential('missing')).toBeNull();
  });

  it('verifies the legacy env ADMIN_TOKEN (bootstrap credential)', () => {
    vi.stubEnv('ADMIN_TOKEN', 'legacy-bootstrap-token');
    expect(verifyAdminBearer('legacy-bootstrap-token')).toBe('env:ADMIN_TOKEN');
    expect(verifyAdminBearer('legacy-bootstrap-tokens')).toBeNull();
  });

  it('caps the number of active credentials', () => {
    expect(() => {
      for (let i = 0; i < 25; i += 1) createAdminCredential(`c-${i}`, 'test');
    }).toThrow(/Too many active admin credentials/);
  });

  it('listing never exposes token hashes', () => {
    createAdminCredential('secret-holder', 'test');
    const listing = JSON.stringify(listAdminCredentials());
    expect(listing).not.toContain('tokenHash');
    expect(listing).toContain('secret-holder');
  });
});

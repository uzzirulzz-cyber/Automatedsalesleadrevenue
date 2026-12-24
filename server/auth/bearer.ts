import crypto from 'node:crypto';

// Both credential stores issue the same bearer format. Only the digest is persisted.
export function issueAdminBearer(): string {
  return `pbadm_${crypto.randomBytes(32).toString('hex')}`;
}

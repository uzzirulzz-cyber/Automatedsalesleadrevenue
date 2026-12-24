import crypto from 'node:crypto';
export function id(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

export function hash(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

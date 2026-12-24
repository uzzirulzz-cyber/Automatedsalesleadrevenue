// server/communications/env.ts — environment truthiness helper
// Extracted from server/communications.ts (Phase 1: module separation)

export function envTruthy(value: string | undefined): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

// A deployment sender takes precedence over a stale address saved by an older client.
export function emailSender(configured?: string, requested?: string, saved?: string): string | undefined {
  const address = configured?.trim() || requested?.trim() || saved?.trim();
  if (!address || /[\r\n]/.test(address)) return undefined;
  return address;
}

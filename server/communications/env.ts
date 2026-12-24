// server/communications/env.ts — environment truthiness helper
// Extracted from server/communications.ts (Phase 1: module separation)

export function envTruthy(value: string | undefined): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

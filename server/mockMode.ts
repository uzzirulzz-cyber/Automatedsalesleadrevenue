// server/mockMode.ts — explicit opt-in for simulated/mock behaviour (B6).
//
// Decision recorded in the Round 3 audit: autonomous agent flows (discovery,
// payment, acceptance) are still simulated and therefore must never run
// against production data by accident. Every simulated path must check
// isMockMode() and refuse to operate otherwise. Mock mode is OFF unless the
// operator explicitly sets MOCK_MODE=true.

export function isMockMode(): boolean {
  if (process.env.NODE_ENV === 'production' || process.env.CLOUDFLARE_WORKER === 'true') return false;
  return (process.env['MOCK_MODE'] || '').trim().toLowerCase() === 'true';
}

/**
 * Guard for simulated agent/automation entrypoints: throws unless mock mode is
 * explicitly enabled, so accidental activation (default env, prod build) is
 * impossible.
 */
export function assertMockModeAllowed(feature: string): void {
  if (!isMockMode()) {
    throw new Error(
      `"${feature}" uses simulated integrations and is disabled. Set MOCK_MODE=true to enable it explicitly (never in production).`,
    );
  }
}

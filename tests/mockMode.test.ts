import { afterEach, expect, it, vi } from 'vitest';
import { assertMockModeAllowed, isMockMode } from '../server/mockMode';

afterEach(() => vi.unstubAllEnvs());
it.each([
  ['development', undefined, false],
  ['development', 'false', false],
  ['development', ' TRUE ', true],
  ['production', 'true', false],
  ['test', 'true', true],
] as const)('gates simulated entry points in %s with MOCK_MODE=%s', (environment, flag, allowed) => {
  vi.stubEnv('NODE_ENV', environment);
  vi.stubEnv('CLOUDFLARE_WORKER', undefined);
  vi.stubEnv('MOCK_MODE', flag);
  expect(isMockMode()).toBe(allowed);
  const run = () => assertMockModeAllowed('simulation');
  if (allowed) expect(run).not.toThrow();
  else expect(run).toThrow(/disabled/);
});
it('rejects simulation on a Worker even if NODE_ENV is absent', () => {
  vi.stubEnv('CLOUDFLARE_WORKER', 'true');
  vi.stubEnv('NODE_ENV', undefined);
  vi.stubEnv('MOCK_MODE', 'true');
  expect(isMockMode()).toBe(false);
});

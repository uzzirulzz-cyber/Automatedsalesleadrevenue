import { vi } from 'vitest';

import worker from '../../worker.ts';

// Shared constants and request helpers for the worker gate test files in
// tests/worker/. Extracted verbatim from the original tests/worker.test.ts
// header. The vi.mock registrations for 'cloudflare:node' and '../server.ts'
// are duplicated in each consuming test file (the server mock specifier is
// re-based to '../../server.ts' from this directory) so that hoisted mocks
// apply before worker.ts is imported.

export const PIN = '123456';
export const ORIGIN = 'https://org.playbeat.digital';
export const ACCESS_COOKIE = 'playbeat_access';
export const SESSION_SECONDS = 8 * 60 * 60;

export const ctx = { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as any;

export function makeEnv(overrides: Record<string, unknown> = {}): any {
  return {
    PLAYBEAT_PIN: PIN,
    ADMIN_TOKEN: undefined,
    ASSETS: {
      fetch: async () =>
        new Response('<html>asset</html>', {
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        }),
    },
    ...overrides,
  };
}

export function get(path: string, init: RequestInit = {}, env: any = makeEnv()) {
  return worker.fetch(new Request(`${ORIGIN}${path}`, init), env, ctx);
}

export async function postForm(path: string, fields: Record<string, string>, env: any = makeEnv()) {
  const body = new URLSearchParams(fields);
  return worker.fetch(new Request(`${ORIGIN}${path}`, { method: 'POST', body }), env, ctx);
}

export async function login(fields: Record<string, string> = { pin: PIN }, env: any = makeEnv()) {
  return postForm('/pin', fields, env);
}

/** Mirrors worker.ts sign(): deterministic HMAC-SHA256 hex of `value` under `pin`. */
export async function hmacHex(value: string, pin: string) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(pin),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(value));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Builds a correctly-signed cookie value for a given expiry epoch-seconds. */
export async function makeCookie(expiresEpochSeconds: number, pin = PIN) {
  return `${expiresEpochSeconds}.${await hmacHex(String(expiresEpochSeconds), pin)}`;
}

export function sessionValueFrom(setCookie: string) {
  const [pair] = setCookie.split(';');
  return pair.slice(ACCESS_COOKIE.length + 1);
}

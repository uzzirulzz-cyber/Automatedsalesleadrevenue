// Session/auth primitives for the Cloudflare Worker PIN gate.
// Extracted verbatim from worker.ts (no behavior change).

export const ACCESS_COOKIE = 'playbeat_access';
export const SESSION_SECONDS = 8 * 60 * 60;
const encoder = new TextEncoder();

export function safeNext(value: FormDataEntryValue | string | null): string {
  const candidate = String(value || '/');
  const target = new URL(candidate, 'https://playbeat.local');
  if (target.origin !== 'https://playbeat.local') return '/';
  return `${target.pathname}${target.search}${target.hash}`;
}

export function equalStrings(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let i = 0; i < left.length; i += 1) {
    difference |= left.charCodeAt(i) ^ right.charCodeAt(i);
  }
  return difference === 0;
}

export async function sign(value: string, pin: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(pin),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(value));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function createSession(pin: string): Promise<string> {
  const expires = Math.floor(Date.now() / 1000) + SESSION_SECONDS;
  return `${expires}.${await sign(String(expires), pin)}`;
}

export async function hasValidSession(request: Request, pin: string): Promise<boolean> {
  const cookie = (request.headers.get('Cookie') || '')
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${ACCESS_COOKIE}=`));
  if (!cookie) return false;

  const [expires, providedSignature, ...rest] = cookie.slice(ACCESS_COOKIE.length + 1).split('.');
  if (!expires || !providedSignature || rest.length > 0) return false;
  if (!Number.isFinite(Number(expires)) || Number(expires) <= Math.floor(Date.now() / 1000)) return false;
  const expectedSignature = await sign(expires, pin);
  return equalStrings(providedSignature, expectedSignature);
}

export function sessionCookie(value: string, maxAge = SESSION_SECONDS): string {
  return `${ACCESS_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
}

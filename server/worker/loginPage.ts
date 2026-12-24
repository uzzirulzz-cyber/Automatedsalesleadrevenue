import { loginStyles } from './loginStyles.ts';
// HTML responses for the Worker PIN gate login screen.
// Extracted verbatim from worker.ts (no behavior change).

export function htmlResponse(body: string, status = 200, headers: HeadersInit = {}): Response {
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy':
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      ...headers,
    },
  });
}

export function loginPage(next: string, error = '', status = 200): Response {
  const escapedNext = next
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const escapedError = error.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return htmlResponse(
    `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="theme-color" content="#030912">
  <meta name="robots" content="noindex,nofollow">
  <title>PlayBeat Digital · Enterprise Access</title>
  <style>${loginStyles}  </style>
</head>
<body>
  <main class="page">
    <header class="topbar">
      <div class="brand">
        <div class="mark" aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M4 3.5 21 12 4 20.5Z"/></svg>
        </div>
        <div><strong>PLAYBEAT DIGITAL</strong><span>Global Ecosystem</span></div>
      </div>
      <div class="pill"><i aria-hidden="true"></i><span>Enterprise access</span></div>
    </header>

    <section class="workbench" aria-label="Private workspace sign in">
      <div class="aside">
        <p class="eyebrow">Private enterprise suite</p>
        <div class="intro-copy">
          <h1>Commercial intelligence.<br><span>Enterprise control.</span></h1>
          <p class="lede">PlayBeat Digital brings markets, customers, campaigns, and operations into one private command center for teams that execute at speed.</p>
          <div class="feature-list">
            <div class="feature">
              <span class="feature-icon" aria-hidden="true">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m4 17 5-4 4 2 6-8"/><path d="M15 7h4v4"/></svg>
              </span>
              <span><strong>Unified command</strong>Markets, leads, campaigns, and service workflows in one view.</span>
            </div>
            <div class="feature">
              <span class="feature-icon" aria-hidden="true">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m12 3 8 4v6c0 4-3.5 6.7-8 8-4.5-1.3-8-4-8-8V7Z"/><path d="m9 12 2 2 4-4"/></svg>
              </span>
              <span><strong>Restricted operator access</strong>A six-digit workspace PIN and an encrypted, device-bound session.</span>
            </div>
          </div>
        </div>

        <div class="insight" aria-hidden="true">
          <div class="insight-head">
            <span>Market & operational intelligence</span>
            <span class="insight-live"><i></i>Integrated</span>
          </div>
          <svg class="spark" viewBox="0 0 300 70" preserveAspectRatio="none">
            <defs>
              <linearGradient id="spark-fill" x1="0" x2="0" y1="0" y2="1">
                <stop offset="0" stop-color="#94a3b8" stop-opacity=".27"/>
                <stop offset="1" stop-color="#94a3b8" stop-opacity="0"/>
              </linearGradient>
            </defs>
            <path class="area" d="M0 54 28 48 54 51 82 38 111 42 140 29 168 34 197 20 226 26 255 14 300 8v62Z"/>
            <path class="line" d="M0 54 28 48 54 51 82 38 111 42 140 29 168 34 197 20 226 26 255 14 300 8"/>
          </svg>
          <div class="insight-foot"><span>Exchange · Leads · CRM</span><span>One private workspace</span></div>
        </div>
      </div>

      <div class="access">
        <form class="access-form" method="post" action="/pin">
          <div class="access-head">
            <div>
              <p class="form-eyebrow">Secure access</p>
              <h2>Welcome back</h2>
            </div>
            <span class="restricted"><i aria-hidden="true"></i>Restricted</span>
          </div>
          <p class="form-sub">Enter your six-digit operator PIN to unlock the workspace.</p>
          ${escapedError ? `<div class="error" role="alert">${escapedError}</div>` : ''}
          <label class="form-label" for="pin">Operator PIN</label>
          <div class="pin-wrap">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>
            <input id="pin" name="pin" type="password" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="current-password" required autofocus title="Enter six digits">
          </div>
          <div class="form-actions">
            <button type="submit">Unlock workspace</button>
          </div>
          <p class="button-note"><i aria-hidden="true"></i>Protected workspace access</p>
          <p class="admin-hint">Need access? Contact your PlayBeat administrator.</p>
          <div class="access-foot">
            <span><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 3 5 6v6c0 4 3 7 7 9 4-2 7-5 7-9V6Z"/></svg>Encrypted session</span>
            <span>8-hour duration</span>
          </div>
          <input type="hidden" name="next" value="${escapedNext}">
        </form>
      </div>
    </section>

    <footer class="page-footer">
      <span>© 2026 PlayBeat Digital</span>
      <span>Enterprise operations · Authorized use only</span>
    </footer>
  </main>
</body>
</html>`,
    status,
  );
}

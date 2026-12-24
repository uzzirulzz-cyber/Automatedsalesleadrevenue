# PlayBeat CRM — Enterprise Repair Round 4 (Blockers B2–B7)

Base: `main @ 69380a1` (audit round 3) · Date: 2026-12-24
Branch/commit: `repair/audit-round-4` · Verdict: **CONDITIONALLY READY** (only B7 live-credential verification remains)

## Verification (exact results)

- `npx vitest run` → 48 files / **958 tests passed** (was 933; +25 new tests)
- `npx tsc --noEmit` → exit 0
- `npx eslint .` → 0 errors
- `NODE_ENV=production npx vite build` → exit 0
- `npm audit` (+ `--omit=dev`) → 0 vulnerabilities

## Blocker resolution

| Blocker                               | Status                  | Implementation                                                                                                                                                                                                                                                                                                |
| ------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1 push branch                        | ✅ done (round 3 merge) | `main` fast-forwarded to `69380a1`                                                                                                                                                                                                                                                                            |
| B2 per-route auth, Node/Vercel/Docker | ✅                      | `server/operatorAuth.ts` — mutating `/api` requests require an OAuth session or Bearer admin credential when `NODE_ENV=production` (or `OPERATOR_AUTH_MODE=required/off` overrides). Worker deployments stay PIN-gated. Webhooks, `/api/sales/*` (own auth), `/api/auth/*` exempt.                            |
| B3 durable session store              | ✅                      | `server/auth/sessionStore.ts` + `server/auth/durableStore.ts` — atomic, coalesced JSON persistence under `PLAYBEAT_DATA_DIR/oauth-sessions.json`; sessions survive restarts; `oauthHelpers.ts` delegates to it.                                                                                               |
| B4 rotatable expiring credentials     | ✅                      | `server/auth/adminCredentials.ts` — per-principal labelled tokens (SHA-256 stored, plaintext shown once, 1–365 day TTL, revocable, cap 20 active). Routes: `GET/POST/DELETE /api/auth/admin-credentials` (fail closed even in dev). Legacy `ADMIN_TOKEN` still accepted as bootstrap; retire after migration. |
| B5 Polar webhook HMAC + Meta replay   | ✅                      | `server/polarWebhook.ts` + `POST /api/polar/webhook` — fail-closed HMAC-SHA256 over raw body (`POLAR_WEBHOOK_SECRET`, `webhook-secret` header) + 15-min duplicate-event guard. Meta/WhatsApp: replay window `META_WEBHOOK_REPLAY_WINDOW_MINUTES` (default 10) rejects stale timestamps; id dedupe retained.   |
| B6 mock-functionality decision        | ✅                      | `server/mockMode.ts` — `MOCK_MODE=true` explicit opt-in; `startOrchestration()` refuses to run simulated agents otherwise; `/api/health` reports `mockMode`/`operatorAuth` for smoke checks.                                                                                                                  |
| B7 live integration verification      | 📋 open                 | Requires real credentials — operator checklist: `docs/LIVE_INTEGRATION_CHECKLIST.md`.                                                                                                                                                                                                                         |

## Security notes

- New env vars documented in `.env.example` + `RUNBOOK.md`: `POLAR_WEBHOOK_SECRET`, `META_WEBHOOK_REPLAY_WINDOW_MINUTES`, `OPERATOR_AUTH_MODE`, `MOCK_MODE`.
- Credential minting/listing never exposes token hashes (asserted by tests).
- The Polar webhook is exempt from CSRF/origin guard (cross-origin by design) but HMAC fail-closed; raw-body capture extended to `/api/polar/webhook`.

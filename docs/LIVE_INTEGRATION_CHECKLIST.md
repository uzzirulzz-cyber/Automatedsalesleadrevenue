# Live Integration Verification Checklist (Blocker B7)

The Round 3/4 repairs are verified by automated tests against stubbed
providers. Before real production traffic, an operator with live credentials
must complete each check below and record the evidence (request id, timestamp,
response snippet). Nothing here can be automated without the real secrets —
that is the point.

## 1. Google OAuth 2.0

- [ ] `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` are the production values (not the AI Studio test pair).
- [ ] Production redirect URI `https://playbeat.digital/auth/callback` (+ `/api/callback`, `/api/callbacl` if used) is registered in Google Cloud Console → Credentials.
- [ ] Sign-in popup completes, `GET /api/auth/status` returns `connected: true` with the expected email.
- [ ] Restart the server, repeat `GET /api/auth/status` — the session must survive (B3 durable store).
- [ ] `POST /api/auth/logout` with a foreign `Origin` returns 403; with the app origin it clears the session.

## 2. Operator auth & credentials (B2/B4)

- [ ] Deployed non-Worker environment runs with `NODE_ENV=production` (or `OPERATOR_AUTH_MODE=required`).
- [ ] `POST /api/leads` without credentials returns 401.
- [ ] With `Authorization: Bearer <minted credential>` it reaches validation.
- [ ] Mint a credential via `POST /api/auth/admin-credentials`, use it, then revoke it and confirm 401.
- [ ] Confirm the legacy `ADMIN_TOKEN` still authenticates; schedule its removal after all consumers have minted credentials.

## 3. Meta / WhatsApp Cloud API

- [ ] `META_APP_SECRET` set — `POST /api/lp/webhooks/meta` with an invalid signature returns 400.
- [ ] Webhook subscription in the Meta dashboard passes verification (`hub.verify_token`).
- [ ] Send a real inbound WhatsApp message: it appears in the conversation list with the correct phone number.
- [ ] Replay the same delivery (Meta redelivers) — no duplicate message.
- [ ] Deliver a message with a timestamp older than `META_WEBHOOK_REPLAY_WINDOW_MINUTES` — rejected.

## 4. Polar.sh

- [ ] `POLAR_ACCESS_TOKEN` / `POLAR_ORGANIZATION_ID` valid — `GET /api/polar/overview` returns products.
- [ ] Configure the same secret in the Polar dashboard and `POLAR_WEBHOOK_SECRET`.
- [ ] Point the Polar webhook at `https://playbeat.digital/api/polar/webhook` — test delivery returns `{received: true}` and an audit entry appears.
- [ ] Tamper the signature header — request rejected with 400.

## 5. Cloudflare

- [ ] `CLOUDFLARE_API_TOKEN` with Zone/DNS/R2 scopes for `playbeat.digital`.
- [ ] `POST /api/cloudflare/zone/ensure` returns the existing zone (idempotent).
- [ ] R2 snapshot upload writes to the configured bucket.

## 6. Sales agent (D1)

- [ ] Worker deployed with `DB` binding; `GET /api/sales/health` returns `{ok:true}`.
- [ ] Bearer `ADMIN_TOKEN` or minted credential authorizes `POST /api/sales/leads`.
- [ ] Outreach approval flow (`/api/sales/outreach/:id/approve`) still requires human approval.

## 7. Mock mode (B6)

- [ ] `MOCK_MODE` is empty/`false` in production.
- [ ] `GET /api/health` reports `mockMode: false` and `operatorAuth: true`.

## 8. Data & backups

- [ ] Backup of the workspace state (R2 snapshot or DB dump) exists and restores into a scratch environment.
- [ ] `npm audit` clean on the deployed commit.

Evidence log (fill in):

| Check | Date | Operator | Evidence |
| ----- | ---- | -------- | -------- |
|       |      |          |          |

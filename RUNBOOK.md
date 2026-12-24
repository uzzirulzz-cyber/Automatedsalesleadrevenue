# Operations Runbook

## Secret rotation

1. Create replacement credentials in the provider dashboard.
2. Add secrets to the deployment platform or Cloudflare Workers secret store.
3. Deploy the application with the new secret set.
4. Verify health and one provider read operation.
5. Revoke the old credential and remove local exports.

Never paste credentials into source, CI YAML, screenshots, logs, or support tickets.

## Cloudflare secrets

```powershell
npx wrangler secret put CLOUDFLARE_API_TOKEN
npx wrangler secret put CLOUDFLARE_R2_ACCESS_KEY_ID
npx wrangler secret put CLOUDFLARE_R2_SECRET_ACCESS_KEY
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put META_ACCESS_TOKEN
npx wrangler secret put POLAR_ACCESS_TOKEN
npx wrangler secret put QATOM_API_KEY
npx wrangler secret put QATOM_FULFILMENT_TOKEN
npx wrangler secret put GITHUB_TOKEN
npx wrangler deploy
```

## Health and verification

- Application: `GET /api/health`
- Authentication: `GET /api/auth/status`
- Cloudflare: `GET /api/cloudflare/overview`
- GCP: `GET /api/gcp/overview`
- Meta: `GET /api/meta/overview`
- Polar: `GET /api/polar/overview`
- Storefront: `GET /api/storefront/overview`
- Qatom: `GET /api/qatom/overview`

Every response should include an `x-request-id` header. Include that value when investigating failures.

## Deployment rollback

1. Stop accepting deployments and preserve the failing request ID and logs.
2. Confirm whether the failure is configuration, dependency, migration, or application code.
3. Restore the previous Cloudflare deployment or remove the latest application revision.
4. Restore the previous D1 migration only as a database-reviewed last resort.
5. Verify health and critical read operations before reopening traffic.

## Dependency incidents

- Run `npm ci` to reproduce dependency state from `package-lock.json`.
- Run `npm run audit:dependencies` to identify production vulnerabilities.
- Upgrade the affected package and run tests, typecheck, build, and a provider smoke test.
- Record the incident and follow-up in `CHANGELOG.md`.

## Monitoring

For production, configure Cloudflare logs or an external log service for structured JSON output. Add alerts for 5xx percentage, rate-limit spikes, OAuth failures, D1/D1 migration errors, and external provider outages.

## Operator Authentication & Credentials (Round 4)

Non-Worker deployments (Node, Docker, Vercel) now authenticate every mutating
`/api` request (B2). Accepted credentials:

1. **Google OAuth session cookie** — sessions are persisted durably under
   `PLAYBEAT_DATA_DIR/oauth-sessions.json` (B3) and survive restarts.
2. **`Authorization: Bearer <token>`** — either a minted admin credential (B4)
   or the legacy `ADMIN_TOKEN` (still works, plan to retire it).

Enforcement mode:

- `OPERATOR_AUTH_MODE=required` → always enforce (recommended for staging too)
- unset → enforce only when `NODE_ENV=production` (default production behavior)
- `OPERATOR_AUTH_MODE=off` → escape hatch, never in production
- Cloudflare Worker deployments remain gated by the site-PIN layer in `worker.ts`.

### Minting / rotating admin credentials

```
curl -X POST https://playbeat.digital/api/auth/admin-credentials \
  -H "Authorization: Bearer $LEGACY_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"label":"ci-runner","ttlDays":30}'
```

The plaintext token is returned exactly once (only its SHA-256 hash is
stored). Revoke with `DELETE /api/auth/admin-credentials/:id`; list with `GET
/api/auth/admin-credentials`. Expired and revoked credentials fail closed.

### Webhooks

- Polar deliveries land on `/api/polar/webhook` and must carry the
  `webhook-secret` HMAC-SHA256 header keyed by `POLAR_WEBHOOK_SECRET`; duplicate
  event ids within 15 minutes are rejected.
- Meta/WhatsApp messages older than `META_WEBHOOK_REPLAY_WINDOW_MINUTES`
  (default 10) are rejected as replays.

### Mock mode

Autonomous agents refuse to start unless `MOCK_MODE=true`. `GET /api/health`
reports `mockMode` and `operatorAuth` flags for deployment smoke checks.

Pre-production live verification steps: `docs/LIVE_INTEGRATION_CHECKLIST.md`.

## Tenant isolation, roles and recovery

Architecture, the RBAC matrix and the money rules live in
`docs/ENTERPRISE_TENANCY.md`. Operational essentials:

```bash
# Apply control-plane migrations (additive, transactional, recorded in schema_migrations)
npx tsx scripts/tenant-ops.ts migrate

# Who is a member of an organization, and what did they do?
npx tsx scripts/tenant-ops.ts members --org default
npx tsx scripts/tenant-ops.ts audit  --org default --limit 20

# Integration status: connected / stale / unavailable + provider retry counters
npx tsx scripts/tenant-ops.ts health --org default

# Backup and prove it restores
npx tsx scripts/tenant-ops.ts backup --out backups/tenant-$(date +%Y%m%d).sql
npx tsx scripts/tenant-ops.ts verify-restore --in backups/tenant-20260101.sql
```

Recovery order after a bad deploy or corrupt data: stop writes, restore the dump into a
scratch database with `verify-restore`, confirm `integrity_check=ok` and the row counts,
then point `PLAYBEAT_SQLITE_PATH` (or the D1 binding, via `wrangler d1 execute`) at the
verified copy. `GET /api/tenant/integrations` and `/api/health` both report storage state.

Incident notes:

- A `403 tenant_denied` audit row means someone tried to select an organization they are
  not a member of; a foreign record read returns `404` by design so existence is not leaked.
- A `payment.replayed` audit row with `provider_events.attempt > 1` is expected behaviour
  for provider retries — revenue is not double-counted, and the response is
  `counted: false`.
- `payment.recorded` with `delivery.disposition = "out_of_order"` means a stale provider
  event arrived after a newer one; reconcile manually before accepting it.
- Quota/seat changes, quote approvals and deal-term approvals are all server-enforced:
  the UI mirrors `GET /api/tenant/me` rather than deciding anything itself.

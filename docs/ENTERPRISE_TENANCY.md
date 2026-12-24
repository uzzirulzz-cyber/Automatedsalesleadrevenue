# PlayCRM enterprise tenancy, roles and recovery

This document describes the organization (tenant) model that the lead-to-revenue
workflow runs on, how access is enforced, what is audited, and how to back the data up
and restore it.

## Storage topology

| Concern                                                                                | Where it lives                                                                                                                                                                                                 | Enforced by                                                                                                          |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Control plane: organizations, users, roles, invitations, principals, audit             | SQL tables (`orgs`, `users`, `org_members`, `org_invitations`, `auth_principals`, `audit_events`) created by [`migrations/0004_enterprise_control_plane.sql`](../migrations/0004_enterprise_control_plane.sql) | `node:sqlite` locally/Docker, D1 in the Worker, both through [`server/db/relational.ts`](../server/db/relational.ts) |
| Tenant CRM data (leads, deals, quotes, payments, refunds, funnel events, ad snapshots) | One JSON document per organization in `tenant_states.org_id`                                                                                                                                                   | every read/write in [`server/tenant/store.ts`](../server/tenant/store.ts) is keyed by `org_id`                       |
| Inbound provider events (payment/refund deliveries)                                    | `provider_events`, unique on `(org_id, provider, external_id)`                                                                                                                                                 | database constraint + [`recordProviderEvent`](../server/salesflow/routes.ts)                                         |
| Legacy single-workspace screen data                                                    | unchanged (`.data/playbeat-db.json`, or the D1 `ecosystem_state` row)                                                                                                                                          | existing `/api/...` routes                                                                                           |

The same SQL runs in both runtimes: the app calls `getRelationalDb(env)`, which uses the
D1 binding when present and otherwise opens the SQLite file at `PLAYBEAT_SQLITE_PATH`
(default `<data dir>/playbeat-crm.sqlite`).

Migrations are **additive** — no existing table is altered or dropped, and each file is
applied inside its own transaction and recorded in `schema_migrations`, so a failure
rolls back instead of half-applying.

## Identity

`resolvePrincipal` in [`server/tenant/context.ts`](../server/tenant/context.ts) accepts, in
order:

1. `Authorization: Bearer <token>` — hashed and matched against `auth_principals`, which
   bind a machine credential to a user. Mint one with
   `npx tsx scripts/tenant-ops.ts principal --org acme --email rep@acme.example`.
2. The Google OAuth session cookie (`oauth_session`) — resolved to a user by verified email.
3. The Worker PIN session cookie (`playbeat_access`) — acts as the default organization's
   owner, which is the access the PIN already grants today.
4. **Local development only**: when operator auth is not enforced
   (`OPERATOR_AUTH_MODE` unset/off and `NODE_ENV != production`), the request is treated as
   the default organization's owner. There is no fallback under enforcement.

The organization is derived from membership. `X-Playbeat-Org` (or `?orgId=`) may only
**select among the caller's own organizations**; selecting a foreign one returns
`403 tenant_denied` and writes an audit event. A resource belonging to another
organization is answered as `404`, never as `403`, so existence is not leaked.

## Roles

| Role      | Intended for               | Notable grants                                                            | Notable denials                           |
| --------- | -------------------------- | ------------------------------------------------------------------------- | ----------------------------------------- |
| `owner`   | accountability for the org | everything, incl. `org.update`                                            | —                                         |
| `admin`   | workspace admins           | members, invitations, roles, approvals, exports, audit                    | cannot mutate org identity (`org.update`) |
| `manager` | sales leads                | quote/outreach approval, deal-term approval, assignments, payments, audit | invitations, roles                        |
| `rep`     | sellers                    | capture/import/score/assign leads, create + send quotes, drafts, checkout | approvals, payment recording, audit       |
| `finance` | billing                    | record payments, refund, read revenue, record ad figures                  | invitations, approvals, audit             |
| `viewer`  | read-only                  | read endpoints                                                            | all writes, audit                         |

The matrix is the single source of truth in [`server/tenant/roles.ts`](../server/tenant/roles.ts);
`GET /api/tenant/me` returns the caller's effective permission list so the UI can disable
rather than fake actions.

## Audit

Every route that changes money, terms, approvals, membership or exports writes an
`audit_events` row with `actor_id`, `actor_role`, `outcome` and a redacted detail blob.
Recorded actions include: `member.added`, `member.role.changed`, `member.removed`,
`invitation.created/accepted/revoked`, `principal.revoked`, `data.exported`,
`data.export_failed`, `quote.approved`, `quote.sent`, `outreach.approved`,
`outreach.marked_sent`, `deal.terms_approved`, `deal.stage_changed`, `payment.recorded`,
`payment.replayed`, `payment.refunded`, `demo.seeded`, `auth.*` and `tenant.denied`.

Read them with `GET /api/tenant/audit?action=&limit=&from=` (admin/owner/manager) or
`npx tsx scripts/tenant-ops.ts audit --org acme --limit 20`.

## Money rules

- A quote is a pricing commitment: `pending_approval` → `approved` (needs `approvalRef`) →
  `sent`. Editing terms after approval resets it to `pending_approval`.
- Sending outreach requires operator approval **and** recorded consent; opted-out contacts
  are refused. Marking sent records the fact only — live delivery stays behind
  `/api/sales` and needs explicit approval.
- Payments are idempotent on `(org_id, provider, external_id)`. A replay returns
  `outcome: "duplicate"`, `counted: false` and bumps `provider_events.attempt`; an event
  older than the stored one is marked `out_of_order` and does not mutate the ledger.
- Collected revenue counts confirmed payments; refunds are a separate number and netting
  happens once (`netCollected = collectedRevenue - refunds`).
- Pipeline value, closed-won value and collected revenue are reported separately, per
  currency, with no conversion. Missing provider data is `null`, never `0`.
- Synthetic rows carry `demo: true` and are excluded from `/api/flow/revenue` unless
  `includeDemo=true`.

## Backup and restore

```bash
# Local/Docker (SQLite)
npx tsx scripts/tenant-ops.ts migrate
npx tsx scripts/tenant-ops.ts backup --out backups/tenant-$(date +%Y%m%d).sql
npx tsx scripts/tenant-ops.ts verify-restore --in backups/tenant-20260101.sql
```

`verify-restore` replays the dump into a throwaway database, runs `PRAGMA integrity_check`
and compares `orgs`, `org_members` and `tenant_states` row counts against the source.
The automated equivalent is
[`tests/tenant/foundation.test.ts`](../tests/tenant/foundation.test.ts), which also proves
that applying the enterprise migration to a database that already holds `ecosystem_state`
rows leaves those rows intact.

For the Worker, apply and back up through the platform instead:

```bash
wrangler d1 migrations apply <D1_BINDING> --local     # then --remote after review
wrangler d1 export <D1_BINDING> --remote --output=backups/d1-$(date +%Y%m%d).sql
wrangler d1 execute <D1_BINDING> --local --file=backups/d1-20260101.sql
```

## Running the flows locally

```bash
npm ci
npm run dev                    # Express + Vite on http://localhost:3000
npm run test:coverage          # suites + enforced coverage thresholds
npm run build                  # production bundle
```

Walk the workflow without touching a provider:

```bash
# 1. provision (creates the default org, seeds nothing)
npx tsx scripts/tenant-ops.ts migrate

# 2. capture an attributed lead, then a duplicate submission
curl -sX POST localhost:3000/api/flow/leads/capture -H 'content-type: application/json' \
  -d '{"company":"Acme Freight","email":"rina@acme.example","source":"webinar",
       "utm":{"campaign":"q1-dispatch"},"consent":{"status":"granted","evidence":"form"},
       "dealValue":4000,"currency":"USD"}'

# 3. quote → approve → send → checkout → payment (replay it once) → revenue
curl -sX POST localhost:3000/api/flow/quotes -H 'content-type: application/json' \
  -d '{"dealId":1,"items":[{"label":"Dispatch rebuild","qty":1,"unitPrice":3600}]}'
curl -sX POST localhost:3000/api/flow/quotes/1/approve -H 'content-type: application/json' \
  -d '{"approvalRef":"PRICE-1","approvedBy":"Owner"}'
curl -sX POST localhost:3000/api/flow/quotes/1/send
curl -sX POST localhost:3000/api/flow/payments -H 'content-type: application/json' \
  -d '{"dealId":1,"quoteId":1,"amount":3600,"currency":"USD","provider":"manual","externalId":"evt-1"}'
curl -s 'localhost:3000/api/flow/revenue?includeDemo=true'
```

Open **Sales Worker** for the rep queues and **Revenue Flow** for the reconciled
dashboard. `POST /api/flow/demo/seed` fills an organization with labelled synthetic rows
(`demo: true`) for demos; they stay out of production metrics.

## Still requires provider setup

| Integration                    | What is missing                                | Blocked until                                                              |
| ------------------------------ | ---------------------------------------------- | -------------------------------------------------------------------------- |
| Polar / Stripe checkout        | live or sandbox API keys + webhook secret      | real checkout sessions and signed webhooks                                 |
| USDT TRC-20 verification       | `TRONGRID_API_KEY`, `USDT_ADDRESS`             | on-chain confirmation (currently provider-less by design)                  |
| AdSense earnings               | publisher account + OAuth + approved ad codes  | live ad activation (config API keeps `enabled: false`)                     |
| Google Ads spend / conversions | developer token + customer ID + paid campaigns | spend sync and conversion upload                                           |
| Resend outreach                | `RESEND_API_KEY`, `OWNER_EMAIL`, DNS           | real sending (approval rails exist and are enforced)                       |
| AI research/summaries          | `NVIDIA_API_KEY` (or Gemini)                   | falls back to deterministic rules, labelled as such                        |
| Worker D1/R2                   | bindings applied to the target database        | `wrangler d1 migrations apply` before enabling tenant routes in production |

# PlayBeat Global CRM — production repair plan

## Scope and invariants

- Keep this repository as the canonical application: `uzzirulzz-cyber/PLAYBEAT-GLOBAAAL`.
- Keep PlayBeat Global as the default CRM.
- Keep `org.playbeat.digital` as a restricted back-office entry point.
- Do not replace the existing application, reset production D1, delete outreach history, or send customer messages during engineering tests.
- Preserve the existing Cloudflare Worker and D1 resources. Changes to production bindings/secrets require a reviewed deployment plan.

## Findings to verify and repair

1. **Split CRM persistence (verified):** the back-office LeadPulse21 view reads its outreach list from the `playbeat-sales-agent` D1 database, not `playbeat-global-ecosystem`. The correct production `outreach` table contains 20 rows and matches the 20-record UI history. The earlier 3-row comparison queried the wrong database; there is no demonstrated 20-versus-3 data loss. The broader workspace state and sales-agent tables remain separate stores and need an explicit canonical model/compatibility strategy, but preserve both sources.
2. **Outreach lifecycle:** audit all dispatch rows, including manual drafts. Preserve historical drafts and distinguish draft, approved, queued, sending, sent, delivered, replied, bounced, failed, and cancelled. Add idempotency keys and duplicate detection. Sending must require an explicit approval policy and record provider message IDs and delivery receipts.
3. **Agent lifecycle:** five agent classes exist. Local orchestration now guards duplicate startup, overlapping ticks, timer cleanup, and background promise failures. The Worker runtime still needs a durable execution design; do not rely on in-memory `setInterval` loops in an ephemeral Worker. Use Cloudflare-native scheduled execution / Queues / Workflows or another durable scheduler, with persisted leases, retries, dead-letter handling, heartbeats, and idempotency.
4. **Security:** remove hardcoded operator PIN/admin bearer values from tracked configuration and documentation. Rotate any previously exposed credentials through Cloudflare secrets. Add login throttling, secure session controls, least-privilege role checks, webhook signature validation, and secret-safe logs. Never print secret values in CI or reports.
5. **Health and observability:** the `/api/health` route now probes the configured D1 binding (or workspace persistence adapter) and returns 503 on failure. Remaining work: test this in the Worker runtime and add structured logs, request/correlation IDs, actionable error states, metrics/alerts, and audit records.
6. **Integrations:** verify WhatsApp, email, OAuth, payment, NVIDIA inference, and fulfilment integrations using sandbox/test accounts where available. Do not report an integration as live unless a real authenticated round-trip succeeds.
7. **End-to-end tests:** test lead intake → qualification → canonical CRM → approved outreach → provider send receipt → inbound reply → quote → customer approval → verified payment → fulfilment → completed sale → reporting. Use test fixtures and provider sandboxes; never send real outreach or move real funds in tests.

## Acceptance criteria

- All CRM views and agent APIs read/write the canonical lead identity and reflect updates consistently.
- Historical outreach is preserved and correctly counted; duplicate drafts are detectable, not silently deleted.
- Every dispatch transition is auditable and idempotent; no draft is sent without approval.
- All five agents have durable, observable execution and can recover from Worker restarts.
- Payment success is accepted only from verified provider evidence; client claims cannot mark orders paid.
- Fulfilment is blocked until payment is verified and is idempotent.
- Admin/back-office routes require authentication and authorization; public routes expose no CRM records or secrets.
- D1 migrations are additive, tested, backed up, and reversible where feasible.
- CI passes lint, typecheck, unit/integration tests, coverage gates, production build, and security checks.
- Production deployment is performed only after review and a successful staging/sandbox end-to-end run.

## Work sequence

1. Inventory schemas, routes, UI data sources, migrations, bindings, secrets, and workflows.
2. Add tests and a non-destructive data reconciliation report.
3. Implement canonical CRM persistence and compatibility adapters.
4. Repair outreach state machine and delivery/reply ingestion.
5. Move agent scheduling and task execution to durable Cloudflare primitives.
6. Harden authentication, authorization, secrets, webhook verification, and rate limits.
7. Implement real readiness checks and observability.
8. Verify integrations in sandbox and complete end-to-end tests.
9. Deploy to staging, inspect logs and D1 state, then request explicit production deployment approval.

## Operational guardrails

- Never reset or truncate production D1.
- Never delete or rewrite historical dispatches to make counts look clean.
- Never send bulk outreach automatically as part of a migration or test.
- Never mark payments paid without verified provider evidence.
- Never expose tokens, PINs, customer contact details, or payment secrets in logs or issue comments.
- Do not merge or deploy until CI and staging acceptance criteria pass.


## Implemented on the repair branch

- Added lifecycle guards for agent startup, partial-start rollback, overlapping orchestration ticks, and overlapping per-agent task execution.
- Changed `/api/health` to verify the actual `ecosystem_state` workspace row in D1 rather than returning unconditional success.
- Confirmed the 20 historical outreach rows are in the correct `playbeat-sales-agent` database; no outreach rows were changed.
- Disabled automatic startup of the unfinished autonomous agents. Their current implementation includes simulated prospecting/discovery, simulated negotiation, random payment verification, and simulated customer acceptance. They remain disabled until replaced with real provider-backed, auditable flows.
- Corrected the agent type import and initial TypeScript defects found by CI.
- Removed the previously committed PIN and bearer token values from `wrangler.toml`; see `docs/SECRETS_ROTATION.md`.

## Current deployment gate

Do not deploy until Cloudflare Worker secrets have been rotated and all trusted API callers updated. Do not enable autonomous agents until real payment verification, customer approval, outreach consent/approval, and durable scheduling have passed staging end-to-end tests. The repair branch must pass the repository's existing coverage, typecheck, build, and dependency-audit workflow before merge.

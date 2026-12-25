# Controlled production CRM rollout

The named production Worker is `playbeat-global-ecosystem`. The isolated staging Worker uses a separate D1 database, no real provider secrets and **must** explicitly set `LEGACY_RECONCILIATION_ENABLED=false` with no cron triggers.

After successful production backup, verified build, owner-authorized deployment, and real-source reconciliation, verify the **active version** (not just the build) and the script-level hourly trigger. Version upload alone does not establish the schedule or console log persistence.

Read-only check using an approved Worker-scoped token supplied through the environment (never commit or print it):

```sh
node scripts/crm-release-guard.mjs --version=<active-version-uuid>
```

Missing hourly trigger or console logs exits nonzero. If and only if the operator authorized restoring these exact settings, use:

```sh
node scripts/crm-release-guard.mjs --apply --version=<active-version-uuid>
```

The guard refuses a different Worker/D1 binding, changed active version, disabled reconciliation, or unexpected cron expressions. It only sets the missing hourly schedule and console-log persistence, then reads them back. It doesn't alter routes, secrets, payments or CRM records. Never use the staging token for production. Revoke any temporary access token after use.

Cloudflare schedules may take up to 15 minutes to propagate. Check the next actual scheduled invocation and the sanitized `legacy_reconciliation_completed` log even if zero leads were imported; report a missing/failed execution rather than claiming success from schedule configuration alone. The job remains import-only: it never sends outreach, grants consent, or books payment.

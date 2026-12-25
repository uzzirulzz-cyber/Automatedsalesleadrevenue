# Qualification queue: 10 lanes (operator review)

This is an additive, evidence-tracking queue, not an outreach/bidding tool. It never creates sales leads, sales reps, quotes, invoices, payments, proposals, or provider calls. The existing CRM remains the source of deal and payment records.

## Controlled rollout

1. Review PR #17 and this stacked change. Run the existing CI checks and verify the additive migration `0005_opportunity_qualification.sql` against an isolated database.
2. Keep the staging cron disabled and `OPPORTUNITY_QUALIFICATION_ENABLED` unset or `false`. Run the qualification cycle manually through Sales Worker or the authorized API to validate the queue with real source records held in staging.
3. Import only owner-approved genuine buyer listing source URLs, original IDs, titles and nine evidence gates. Use counts-only dry-run first. Unknown account, eligibility, fee, personnel or proof remains blocked; no advertised-budget projections.
4. In an independently owner-approved production rollout, apply the additive migration before activation and set `OPPORTUNITY_QUALIFICATION_ENABLED=true` as an ordinary Worker variable. Do not change cron bindings: the existing hourly schedule performs at most 10 parallel lanes × 5 items per invocation, only for the default PlayBeat tenant. Leave the flag unset/false to pause scheduled screening immediately. No new provider credentials.
5. Actual submission, accepted terms, awards and cleared receipt verification are human actions. Only an authenticated interactive owner can record their evidence. A Settled record requires a confirmed non-demo, unrefunded existing payment, matching CRM deal and ledger reference, plus the owner-verified receipt reference in that payment's note as `receipt:<reference>`. The software does not inspect the receipt's private bytes or move money. Never mark escrow or pending funds Settled.

Each queue record is deduplicated atomically by tenant, platform/listing ID and canonical URL. Assignment is least-loaded among 10 stable lanes; hash breaks ties. Concurrent cycles use version compare-and-swap per record; screening rechecks once per UTC date, after evidence revisions, or when a previously passing evidence check becomes older than 24 hours. Gate assessments never advance commercial stages. Stalled items surface their blocker, owner or required assignment, and deadlines in the next seven days. To proceed, a human must recheck actual account/listing/eligibility/cost and attach evidence; this system never pretends account state is verified from public listings.

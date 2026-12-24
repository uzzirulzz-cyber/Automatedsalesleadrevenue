OBJECTIVE: Raise this repo's engineering-quality score to 80+ across all dimensions.
Work systematically, one dimension at a time, committing after each verified change.
Do not break existing functionality — run lint/typecheck/tests after every change.

═══════════════════════════════════════

1. CODE CLEANLINESS (35 → 80+)
   ═══════════════════════════════════════

- Identify all files >500 LOC. For each file >1000 LOC, split by responsibility:
  • Separate integration logic (API calls) from business logic from types
  • Extract shared/duplicated code across server/ integration modules (meta.ts, gcp.ts, qatom.ts, mongo.ts, neon.ts) into server/shared/ or server/utils/
  • Split any test file >1000 LOC into per-feature spec files (e.g. meta.auth.spec.ts, meta.webhooks.spec.ts) — never delete test cases, only reorganize
- Add to ESLint config: max-lines (500, skip comments/blank), max-lines-per-function (80), complexity (10)
- Run eslint --fix and prettier --write across the repo; commit as a standalone formatting commit (not mixed with logic changes)
- Verify no file after refactor exceeds 500 LOC without justification in a comment header

═══════════════════════════════════════ 2. ARCHITECTURE & ROBUSTNESS (58 → 80+)
═══════════════════════════════════════

- Add input validation at every API entry point using zod:
  • Define a schema per route/handler in a schemas/ or validators/ directory
  • Validate request body/query/params before any business logic executes
  • Return structured 400 errors on validation failure
- Add error tracking: integrate Sentry (or pino-based error reporting if no external service allowed) at the top-level error handler and in each integration module's catch blocks
- Standardize error handling: create a single AppError class / error middleware used by all server/ modules — no raw try/catch-and-log-only patterns
- Confirm health and metrics endpoints report integration-level status (Mongo/Neon/S3 connectivity), not just process uptime

═══════════════════════════════════════ 3. TEST COVERAGE (62 → 80+)
═══════════════════════════════════════

- First, fix the CI detection mismatch: ensure job names/steps in .github/workflows/ci.yml explicitly name and surface test/lint/typecheck results (some scorers parse job `name:` and step `run:` output — rename ambiguous steps to self-descriptive names like "Run tests with coverage", "Run ESLint", "Run TypeScript typecheck")
- Raise coverage specifically on: payment integration (Polar), Mongo/Neon data layer, auth/session logic
- Add edge-case tests: malformed input, network failure/retry paths, auth token expiry
- Keep test-to-source ratio healthy as files are split — don't let coverage % hide untested branches

═══════════════════════════════════════ 4. DEPENDENCY HEALTH (58 → 80+)
═══════════════════════════════════════

- Add a CI step (or Renovate config) that fails/flags on outdated major-version dependencies, not just audit vulnerabilities
- Pin Node engine version in package.json
- Document update cadence in CONTRIBUTING.md

═══════════════════════════════════════ 5. DOCS & ONBOARDING (68 → 80+)
═══════════════════════════════════════

- Add all missing env vars to .env.example (PB_API_BASE, VERCEL, + the other 5) with one-line comments on purpose/format
- Add an ARCHITECTURE.md: module map, data flow, integration list
- Verify README setup steps run clean on a fresh clone (no assumed local state)

═══════════════════════════════════════ 6. SECURITY HYGIENE (68 → 80+)
═══════════════════════════════════════

- Pair with the input validation work in #2 — this directly fixes the "input_validation_patterns empty" flag
- Add rate limiting on public-facing endpoints if not present
- Confirm all secrets load via env, never fallback defaults in code

═══════════════════════════════════════
CONSTRAINTS
═══════════════════════════════════════

- Do not touch History & Maintenance — unfixable via code changes, skip it
- One dimension per PR/commit batch; keep diffs reviewable
- After each dimension, run: lint, typecheck, test, build — all must pass before moving to the next
- Do not reduce test coverage or remove tests while splitting files

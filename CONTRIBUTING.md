# Contributing

## Setup

Start in a clean checkout with Node 22.13+ in the 22.x line and npm 10+.
Leave local environment files absent. See [first run](docs/ONBOARDING.md)
for the expected results and help with startup.

```sh
npm ci
npm run smoke:local
npm run dev
```

Stop the server with Ctrl+C. Never commit credentials, provider exports or personal documents.

## Development checks

Run the relevant test while working. For a regression, reproduce the failure
and include its test with the fix. Before review, run the checks below.

```sh
npm run typecheck
npm run lint
npm run format:check
npm run test:coverage
npm run build
npm run audit:dependencies
```

The audit needs registry access. GitHub Actions also runs migration validation,
a Worker deployment dry run, the production dependency audit and a secret scan.

## Change expectations

- Keep changes focused and describe the behavioral reason for the change.
- Add or update tests for route behavior and security boundaries.
- Mock external APIs; tests must not require live credentials.
- Keep the configured per-module coverage thresholds passing when changing database or request-validation behavior.
- Preserve existing API response shapes unless the change explicitly defines a migration.
- Use structured JSON logs and request IDs for server diagnostics.
- Avoid adding secrets to `wrangler.toml`, workflow YAML, screenshots, or source comments.

For Docker only, follow the [production build and Docker instructions](README.md#production-build-and-docker). Compose reads a private `.env` file.

## Pull requests

A pull request should include:

1. A short problem statement and implementation summary.
2. A regression test or reproduction steps, the tested commit, and a CI link when available.
3. Any environment or migration requirements.
4. Security and rollback considerations for provider or credential changes.

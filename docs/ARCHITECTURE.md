# Runtime and trust boundaries

## How a request travels

1. `src/App.tsx` loads feature pages on demand. `src/lib/api.ts` describes the JSON contracts. The shared HTTP client includes session cookies. Browser code must never receive a provider credential or a domain secret hash.
2. Local Node starts in `server.ts`. `server/app.ts` assembles Express middleware and routes. Vite serves development assets and Node serves `dist/` in production. On Cloudflare, `worker.ts` and `server/worker/handler.ts` gate requests and delegate static files to the Assets binding.
3. The Worker checks the workspace session. Machine requests such as domain ingestion must authenticate separately. The Node operator guard checks mutating API requests under enforcement. Tenant routes also resolve a principal and organization in `server/tenant/context.ts`.
4. For a tenant sales change, `server/salesflow/routeExecution.ts` coordinates the handler with tenant state and audit records. Authorization decisions use `server/tenant/roles.ts`. Keep tenant data on this path. The older `/api/state` endpoint is a shared workspace snapshot.
5. For a domain event, `server/routes/domains.ts` checks the source, bearer credential and allowed event type. The D1 adapter in `server/db/domain.ts` stores the verifier separately from the response model. Register domains only in a Worker backed by D1.

## Data ownership

| Surface                                | Local Node without accounts                 | Configured environment                            |
| -------------------------------------- | ------------------------------------------- | ------------------------------------------------- |
| Workspace snapshot                     | JSON under `.data/`                         | D1 on Workers, MongoDB or Neon on Node            |
| Membership, roles, tenant state, audit | SQLite and migrations under `migrations/`   | D1 with migrations applied by the operator        |
| Domain registry and event history      | Unavailable, HTTP 503                       | D1 binding                                        |
| Provider dashboards                    | Unconfigured until credentials are supplied | Each provider client uses its own server settings |

The workspace store in `server/db/connection.ts` and the relational store in
`server/db/relational.ts` are separate. A successful health probe only confirms
the workspace adapter. Check `/api/tenant/me` as well when diagnosing migrations.
Changing `PLAYBEAT_DATA_DIR` selects a different local data directory.

## Verification and operations

Use a fresh checkout with Node 22 and run `npm ci`, `npm run smoke:local` and
`npm test`. The startup check supplies no provider credentials and refuses local
dotenv files. It checks responses from the actual development server. It does
not verify live payments, outbound messages, a production deployment or browser interactions.

For authorization and recovery procedures see [enterprise tenancy](ENTERPRISE_TENANCY.md)
and the [runbook](../RUNBOOK.md). Keep production credentials in the deployment
secret store. Leave simulated agents disabled. Use `OPERATOR_AUTH_MODE=required`
for a local authentication exercise and provision a test identity before testing writes.

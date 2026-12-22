# Worker secret rotation — deployment gate

The Worker authentication values must not be committed in `wrangler.toml` or any other tracked file.

## Required bindings

Configure these as Cloudflare Worker secrets for `playbeat-global-ecosystem`:

- `PLAYBEAT_PIN` — a new, randomly generated six-digit operator PIN. The previously committed PIN must be considered compromised and must not be reused.
- `ADMIN_TOKEN` — a new high-entropy bearer token. Update every trusted machine-to-machine caller of `/api/sales/*` to use the new value before rollout.

## Safe rollout order

1. Inventory all trusted callers of the sales-agent API and confirm an owner for each.
2. Generate new values in a password manager or approved secret manager; do not paste them into GitHub issues, pull requests, source code, or chat.
3. Configure the new Worker secrets in Cloudflare and update trusted callers' secret stores.
4. Verify the login flow and an authenticated non-mutating sales-agent health/read endpoint in a staging Worker.
5. Confirm the old credentials no longer work.
6. Only then deploy the reviewed Worker version.

## Important

Removing the old values from `wrangler.toml` does not itself rotate credentials already deployed in Cloudflare. Do not deploy this branch until the two secrets above are configured and all callers have been updated. The current production Worker and its live access settings have not been changed by this branch.

Never put secret values in CI logs. CI should validate source and build artifacts only.

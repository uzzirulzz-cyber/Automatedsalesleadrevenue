# First run on Windows

Use a clean checkout with Node 22.13 or later in the 22.x line and npm 10 or later.
Open PowerShell in the folder containing `package-lock.json`. You can try the
sales workflow without connecting a cloud account or adding customer data.

## Check startup

Keep `.env`, `.env.local`, `.env.development` and `.env.development.local` out of
the checkout for this check. If you already have local settings, use a separate
checkout so you can keep them intact.

```powershell
node --version
npm.cmd --version
npm.cmd ci
npm.cmd run smoke:local
```

Expect two passes. The script starts a temporary server with `MOCK_MODE` unset,
then another with it enabled. It checks database readiness and local sign-in,
then shuts down each server.

## Follow a sale

```powershell
npm.cmd test -- tests/tenant/revenueWorkflow.test.ts
```

The [workflow tests](../tests/tenant/revenueWorkflow.test.ts) assign a lead,
require approval for a quote and process a sandbox payment twice. Check that
revenue is counted once. The tests also verify that a refund affects only the
owning organization and that restricted roles cannot make unauthorized changes.

## Open the app

Run `npm.cmd run dev` and open [the local dashboard](http://127.0.0.1:3000).
The local fallback grants owner access. Keep the server on loopback and avoid
public tunnels. In a second PowerShell window, check the running server.

```powershell
(Invoke-RestMethod 'http://127.0.0.1:3000/api/health').dbReady
(Invoke-RestMethod 'http://127.0.0.1:3000/api/tenant/me').principal.via
```

Expect `True` and `dev-fallback`. Stop the server with Ctrl+C in the first
window. If port 3000 is busy, set `$env:PORT = '3100'` before starting the server
and use 3100 in both checks and the dashboard URL.

## Connect a provider

Use [configuration](../README.md#configuration) to choose one integration.
Copy only the required settings from [the example](../.env.example) into a
local environment file and supply sandbox values. Keep credentials out of Git.
See [contributing](../CONTRIBUTING.md) for the checks to run before review.

# Changelog

## Unreleased

### Maintenance notes

Each entry links a change on main to the check that covers it.

| Date       | Change                                                                     | Verification                                            |
| ---------- | -------------------------------------------------------------------------- | ------------------------------------------------------- |
| 2026-12-24 | Preserve provider currency in Polar prices and orders (`31e26a8`)          | [Currency display](tests/polarDisplay.test.ts)          |
| 2026-12-24 | Export formula-like lead values as text (`465398b`)                        | [Spreadsheet exports](tests/leadCsv.test.ts)            |
| 2026-12-24 | Check Worker login escaping and caching (`279d11e`)                        | [Login page](tests/loginPage.test.ts)                   |
| 2026-12-24 | Restore domain registration and surface failed reads (`72551ed`)           | [Domain registration](tests/domainRegistration.test.ts) |
| 2026-12-24 | Check credential-free startup and bind development to loopback (`33ab529`) | [Startup check](scripts/smoke-local.mjs)                |
| 2026-12-24 | Keep domain verification values on the server (`8b30907`)                  | [Domain routes](tests/domainRoutes.test.ts)             |

### Added

- Vitest and Supertest coverage for health and OAuth boundaries.
- GitHub Actions CI for tests, coverage, dependency audit, typechecking, and production build.
- Express security headers, API rate limiting, structured request logging, request IDs, and central JSON error handling.
- Full local setup and environment documentation.
- Omnichannel communication layer: Email (Resend), WhatsApp (Meta Cloud API), SMS and Voice (Twilio) providers with unified conversations, messages, webhooks, and customer/lead history endpoints.
- Unified Communications Inbox view and Communication Providers settings view wired into the app sidebar.
- WhatsApp inbound webhook with idempotency via providerMessageId.
- Aurora deep water dashboard redesign: deep water aurora background, KPI cards (.card .kpi), gold card, stat tiles (.st), cursor glow radial highlight on cards, responsive and reduced-motion rules preserved.

### Changed

- Server imports no longer open a listening socket; only direct local execution starts the Node server.
- Unknown `/api` routes return JSON 404 responses.
- Cloudflare integration declarations now use local structural D1 types.
- Dashboard theme variables and component styles updated to Aurora deep water palette.

### Security

- Secrets remain outside source control and must be stored in deployment secret managers.
- Exposed provider credentials must be revoked and rotated before reuse.
- Communication provider credentials (RESEND_API_KEY, META_ACCESS_TOKEN, TWILIO_*) configured as Worker secrets, never committed.

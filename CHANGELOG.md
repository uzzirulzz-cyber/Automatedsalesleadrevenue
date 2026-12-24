# Changelog

## Unreleased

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

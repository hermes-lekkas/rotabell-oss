<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Rotabell status

Phases 0 through 5 are complete and the hosted service is live for **Free** and **Team** plans. Phase 6 (Pro phone calls and SMS via Twilio) is implemented and covered by unit and PostgreSQL 17 integration tests; live paid Twilio activation is pending operator account upgrade. Read [the decision record](DECISIONS.md).

## Completed milestones

- **Phase 0 · Foundations (Pass):** Single-container Node.js + React/Vite app backed only by PostgreSQL 17, Drizzle SQL migrations with paired rollbacks, `/healthz`, Docker Compose, and GitHub Actions CI.
- **Phase 1 · Escalation engine (Pass):** Timezone & DST-safe schedules, overrides, alert deduplication, durable PostgreSQL tick queue (`FOR UPDATE SKIP LOCKED`), incident generation locks, retry/fallback delivery, and 1,000-alert burst tests.
- **Phase 2 · Ingest and delivery (Pass):** Generic webhook ingest (`POST /api/v1/integrations/{key}/events`), Alertmanager, Grafana, and Uptime Kuma adapters, Telegram, Slack, Discord, SMTP email, and Web Push (VAPID) delivery channels, plus signed expiring acknowledge/resolve action links.
- **Phase 3 · Dashboard & PWA (Pass):** Session authentication, CSRF protection, onboarding wizard, schedule/policy/service/people editors, incident timeline, responsive mobile layout, and installable PWA with Web Push.
- **Phase 4 · Open-source launch readiness (Pass):** Rendered documentation site (`/docs/`), integration guides, Grafana OnCall and Opsgenie importers, security hardening, `/healthz` stale-tick self-monitoring, and backup/restore recovery drill.
- **Phase 5 · Hosted workspaces & Polar billing (Pass):** PostgreSQL cross-tenant isolation tests, hosted email signup & verification, plan limits (Free/Team/Pro), dual-currency USD/EUR Polar checkout, signed webhook reconciliation & replay protection, one-hour idle Cloud Run escalation verification (`3,660.289s` with zero intervening requests), Cloud Logging URL redaction, and live hosted launch for Free & Team.
- **Phase 6 · Pro phone & SMS (Implemented & CI-verified):** PostgreSQL phone credit ledger (500 monthly Pro credits, 50%/80%/100% admin warnings, daily send limits, zero-credit fallback), 11-country credit weights, OTP phone verification, Twilio SMS & Voice channels with `X-Twilio-Signature` validation, keypad (`1` acknowledge / `2` escalate) and inbound SMS `ACK` webhooks, optional Polar credit top-ups, and dashboard Pro gating UI. Live paid Twilio activation pending operator upgrade.

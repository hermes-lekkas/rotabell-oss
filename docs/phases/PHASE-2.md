<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Phase 2 · Ingest and delivery

## Assumptions

- An integration key belongs to one service and one payload format. Rotabell returns the key once, stores its hash, and counts each webhook request in a shared PostgreSQL rate limit.
- Alertmanager and Grafana use the default grouped JSON format. Uptime Kuma uses its standard JSON webhook. Home Assistant and n8n send the generic event format.
- Notification action links use a configured public base URL and a separate signing secret. Opening a link displays a confirmation form. Submitting it applies the action to the incident generation that was paged.
- A provider that can replay an idempotency key may retry after an interrupted send. For other providers, record send intent before calling the provider. If the result is unknown, record it as uncertain and try the next channel or step.
- Verify local contracts with simulated provider responses. The user supplied a Telegram bot for live verification. Use one private chat designated by the user for test pages.

## Work sequence

1. Add key provisioning and revocation, the ingest endpoint, durable rate limits, and adapter tests.
2. Add expiring action links, a notification log, and tests for acknowledgement from a notification and interrupted delivery.
3. Implement and contract-test Telegram, Slack, Discord, SMTP, and VAPID web push against success and outage responses.
4. Run real Uptime Kuma and Alertmanager through Rotabell to the private Telegram test chat. Record the observed results and audit dependencies.

## Verification

- Confirm each real monitoring source triggers an incident and reaches the designated Telegram chat.
- Confirm that a notification acknowledgement stops subsequent policy steps.
- Check the success and simulated outage contract for all five channels in CI.

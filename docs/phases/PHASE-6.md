<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Phase 6 · Pro tier with phone and SMS

## Assumptions

- Phone calls and SMS are enabled only for hosted organizations on the `pro` plan (and optionally in self-hosted deployments when Twilio credentials are configured). Free and Team hosted organizations see phone and SMS locked with an upgrade link.
- Keep the credit balance and usage ledger in PostgreSQL as the source of truth so a Polar outage never stops a page. Sync usage or top-up credits with Polar asynchronously or via Polar webhooks.
- One credit equals roughly €0.02 of Twilio cost. Country-specific credit weights for SMS and per-minute voice calls are derived from Twilio's published price list and stored in versioned configuration, alongside an allowlist of supported countries and SMS sender-registration requirements.
- Running out of credits, hitting a daily organization send limit, or encountering a Twilio outage must never stop an escalation: the delivery engine records the reason and continues immediately to remaining channels and escalation steps.
- Every phone number must be verified with a hashed, expiring one-time code before Rotabell will page it.
- Twilio account setup, monthly Twilio spending limits, and credit top-up product prices ($20 for 500 credits, $70 for 2,000 credits) require human approval before enabling live paid sends.

## Work sequence

1. Add PostgreSQL schema (`0008_phone_sms.sql` and `.down.sql`) for verified phone contact metadata, hashed one-time phone verification challenges, organization credit ledger (monthly 500-credit Pro grant, one-time top-ups, per-delivery deductions, 50%/80%/100% admin warning watermarks), daily send counters, Twilio delivery correlation tokens, and monthly Twilio cost reporting.
2. Add country credit-weight tables, supported-country allowlist, SMS sender-registration metadata, and abuse/daily-limit guardrails with unit tests.
3. Add phone number verification endpoints (`POST` challenge + verify) with rate limits, expiry, and PostgreSQL integration tests.
4. Implement Twilio `sms` and `voice` adapters behind the existing `DeliveryChannel` interface (`replaySafe: false`), plus `X-Twilio-Signature` verified webhooks for voice keypad input (`1` to acknowledge, `2` to escalate) and inbound SMS reply acknowledgement. Include contract tests covering success, keypad/reply actions, invalid signatures, and simulated Twilio outages.
5. Enforce Pro-only access, local credit deduction, 50%/80%/100% admin warning notifications, and zero-credit fallback to non-phone channels in the hosted delivery path. Add Polar top-up webhook support and a monthly per-organization Twilio cost report endpoint.
6. Update the dashboard UI: lock phone/SMS controls with an upgrade link on Free and Team, add phone verification and credit balance/usage display for Pro, and surface the monthly Twilio cost report.

## Verification

- A Pro test organization receives a real Twilio call and SMS, acknowledges via keypad (`1`) or SMS reply (and escalates via `2`), and the incident timeline records each action.
- Free and Team organizations cannot send calls or SMS; upgrading to Pro in Polar Sandbox unlocks them within a minute.
- At zero credits, chat, email, and push still escalate, and admins receive warnings at 50%, 80%, and 100% credit usage.
- A cost report shows Twilio cost and credit consumption per organization per month.

Record the outcome of each check in [the status file](../STATUS.md). Live Twilio sends require the human checkpoint (Twilio account, monthly spending cap, approved top-up prices, and authorized test numbers).

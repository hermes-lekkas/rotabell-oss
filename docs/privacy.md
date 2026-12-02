<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Privacy Policy

*Last updated: December 2, 2026*

This Privacy Policy explains what data the hosted Rotabell service collects, how it is used, and which third-party processors handle it.

## 1. Data we store

To operate on-call scheduling and alert escalation for your workspace, Rotabell stores:

- **Account and workspace data:** organization and team names, user display names, email addresses, scrypt-hashed passwords, and hashed session tokens.
- **Notification destinations:** user-configured destinations such as email addresses, Telegram chat IDs, Slack/Discord webhook URLs, Web Push subscriptions, and (on Pro) verified phone numbers.
- **On-call and incident records:** schedules, overrides, escalation policies, services, hashed integration webhook keys, normalized alert titles/identifiers, incident state timelines, and delivery attempt logs.
- **Billing and credit metadata:** your organization's active plan, Polar checkout/webhook event receipts, and (on Pro) phone/SMS credit grants and per-delivery usage counts. We do not store payment card numbers.

## 2. How we use data

We use your data solely to:

- Authenticate users and isolate each organization's workspace.
- Receive monitoring webhooks, resolve on-call schedules, and deliver incident notifications.
- Enforce plan limits, manage phone/SMS credit balances, and prevent abuse.
- Respond to support and deletion requests.

We do not sell personal data or use your alerts or contact lists for advertising.

## 3. Infrastructure and subprocessors

The hosted service uses the following providers as needed for configured features:

- **Google Cloud (EU region `europe-west1`):** hosts the application container, PostgreSQL database, and encrypted secrets. Cloud Run request logs exclude webhook key paths and signed notification action links.
- **Polar:** Merchant of Record for paid subscriptions, invoices, taxes, and customer portal sessions. Rotabell shares your organization UUID and billing email with Polar when you start checkout.
- **Email relay (SMTP):** delivers signup verification emails and email incident notifications.
- **Notification channels you enable:** Telegram, Slack, Discord, browser Web Push services, and (for Pro phone/SMS) **Twilio**, receive only the destination and alert text required to deliver the page.

## 4. Cookies and security

- Rotabell uses a strictly necessary, HTTP-only, `SameSite` session cookie for authentication and CSRF protection. We do not use advertising or third-party tracking cookies.
- Passwords, session tokens, signup links, webhook keys, and phone verification codes are stored as cryptographic hashes.

## 5. Retention and deletion

- Resolved incidents are shown according to your active plan window (30 days on Free, 1 year on Team and Pro).
- To request export or deletion of your workspace or personal data, email [hermeslekkasdev@gmail.com](mailto:hermeslekkasdev@gmail.com) from your workspace administrator address.

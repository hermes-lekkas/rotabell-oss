<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Decisions

## Phase 0

- Use Node 22, Fastify, PostgreSQL 17, and Drizzle's PostgreSQL migrator. Check in paired SQL migrations so contributors can review and exercise a rollback. Use a PostgreSQL advisory lock to coordinate application migrations across instances.
- Use the Node test runner for unit and integration tests and a real disposable PostgreSQL database for integration tests. Compile TypeScript before running the tests.
- Stage the code in a private GitHub repository so pull request checks can run before the public launch checkpoint.

## Phase 1

- Resolve local handoffs with Temporal's compatible disambiguation. A handoff in a spring gap shifts forward by the gap. A handoff in a fall overlap uses the first occurrence. [Temporal documentation](https://tc39.es/proposal-temporal/docs/zoneddatetime.html)
- Snapshot policy steps at incident creation. Resolve schedule membership at each step's execution time. Serialize incident changes and delivery against the incident row. A generation change invalidates pending work from the previous state.
- Enable the headless control and scheduler routes with separate bearer tokens. Serve the self-hosted tick loop from the application process. Keep due times and job claims in PostgreSQL.

## Phase 2

- Store only webhook key hashes. Count requests per key in a PostgreSQL window shared by every replica.
- Commit send intent before calling a provider that cannot replay an idempotency key. A restart recovers an interrupted intent as uncertain and advances to an available backup. Retry explicit temporary provider failures with backoff.
- Scope signed acknowledgement and resolution links to the incident generation. A GET displays a confirmation form, and only a valid POST changes incident state.

## Phase 3

- Hash passwords with scrypt. Store hashed session tokens in PostgreSQL and put the corresponding secret in an HTTP-only SameSite cookie. Require a session CSRF token for browser writes. [OWASP password storage guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
- Use a plain letter icon to make the development PWA installable. The product logo remains a human decision.

## Phase 4

- Record the timestamp of each completed tick in PostgreSQL. Read it on `/healthz` so an external uptime check detects a running process whose worker has stopped.
- Require a separate setup token when opening the first workspace over a public host, an external bind, or a configured reverse proxy. Trust forwarding headers only from configured proxy IPs. Let users select a workspace at sign-in when an email is shared. Mask webhook and chat destinations in browser dashboards.
- Charge bulk webhook requests by normalized alert count and reject event times more than five minutes ahead of Rotabell. Apply the same tolerance when reading the watermark of an existing alert stream.
- Restore into a fresh database and invalidate archived credentials before reopening ingress. Keep ticks paused while reviewing pending work.

## Phase 5

- Move the app, CI, and container to Node.js 24 LTS because the pinned Polar SDK `1.3.3` declares Node 24 as its minimum supported runtime. Keep the Node version and container digest pinned. [Polar SDK](https://www.npmjs.com/package/@polar-sh/sdk/v/1.3.3) · [Node.js releases](https://nodejs.org/en/about/previous-releases)

- Use one warm Cloud Run service instance with instance-based billing and the existing PostgreSQL tick loop. Keep CPU available between requests to preserve sub-minute escalation delays. Keep the durable queue compatible with additional replicas so deployments and restarts can resume pending work. [Cloud Run billing](https://docs.cloud.google.com/run/docs/configuring/billing-settings)
- Budget **about €46 per month for the warm worker** in `europe-west1`, before free-tier credits, at 1 vCPU and 512 MiB. The 730-hour estimate is `2,628,000 × ($0.000018 + 0.5 × $0.000002) = $49.93`. Allow about **€55–65 per month** for the initial single-zone sandbox with baseline Cloud SQL and storage in addition to the worker. Extra instances, traffic, backups, logs, egress, storage growth, and taxes can increase spend. On December 1, 2026, the console showed **€262.85** in trial credit expiring **January 4, 2027**. The expiry limits the sandbox timeline even if credit remains. [Cloud Run pricing](https://cloud.google.com/run/pricing) · [Cloud SQL pricing](https://cloud.google.com/sql/pricing) · [ECB reference rates](https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html)
- Configure project-scoped billing email alerts at €50, €150, and €250. Leave automated shutdown disabled so crossing an alert threshold does not stop pages. [Cloud Billing budgets](https://docs.cloud.google.com/billing/docs/how-to/budgets)
- Keep verification and paging SMTP configuration independent. SendPulse Basic offers 12,000 transactional emails per month and up to 50 per hour with an authenticated sender domain. Use the operator's Gmail mailbox for initial signup verification while a sender domain is unavailable. Set an hourly signup limit of 15, reserving room for ordinary mail under Gmail's 500-message daily limit. [SendPulse pricing](https://sendpulse.com/pricing/smtp) · [Sender setup](https://sendpulse.com/knowledge-base/smtp/setup-smtp-server) · [Gmail sending limits](https://support.google.com/mail/answer/22839)
- Use four catalog products to represent Team and Pro in monthly and yearly billing intervals. Polar assigns the interval at product level. Rotabell maps all four products back to the existing Team and Pro entitlements, and verifies the catalog price before opening a checkout. [Polar product API](https://polar.sh/docs/api-reference/products/create)
- Offer both USD and EUR at the operator-approved prices. Team is $29 or €29 monthly and $290 or €290 yearly. Pro is $79 or €79 monthly and $790 or €790 yearly. Confirm the selected currency and price in the server before redirecting to Polar.

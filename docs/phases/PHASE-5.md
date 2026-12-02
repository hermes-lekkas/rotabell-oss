<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Phase 5 · Hosted workspaces and billing

## Assumptions

- Start hosted engineering in the private repository. Public launch, paid production activation, and provider account decisions belong to the human.
- Keep the self-hosted Compose setup available without hosted credentials or plan limits. Use configuration to enable hosted signup and billing explicitly.
- Keep the organization ID in tenant-owned rows, foreign keys, data-access arguments, and worker lookups. Authentication lookups, migrations, and worker heartbeat are instance operations. Tenant settings never grant instance operator access.
- Run one warm Cloud Run instance with CPU allocated continuously and the existing durable tick loop. Use an EU region and a single-zone database for the first sandbox test. Record the estimate and assumptions before building infrastructure. [Decision record](../DECISIONS.md)

## Work sequence

1. Add PostgreSQL isolation tests across signed-in workspaces, public integration keys, incident actions, and worker deliveries. Close any gaps in tenant authority and tenant-bound references.
2. Add hosted signup, hashed one-time email verification, and the Free plan. Provision the initial organization, administrator, and team together after verification. Integrate the email provider selected by the operator.
3. Enforce user, service, and incident-history limits in the hosted data path. Keep alerts and pending escalations independent of the billing provider.
4. Integrate the official Polar SDK in its sandbox. Wire Team and Pro monthly and yearly checkout, the customer portal, and authenticated, retry-safe webhook reconciliation. Use the Rotabell organization UUID as the external customer ID.
5. Add Cloud Run, Cloud SQL, Secret Manager, and billing budget deployment scripts. Use a disposable sandbox deployment for an hour-idle escalation test and the signup, upgrade, and downgrade flow.

## Verification

- Sign up, verify email, create a team, start on Free, upgrade through Polar Sandbox, and downgrade.
- Verify cross-tenant read, write, and paging isolation against PostgreSQL.
- Verify that a hosted escalation fires on schedule after one hour without requests.
- Verify that replaying a signed Polar webhook changes state once and a bad signature is rejected.

Record the outcome of each check in [the status file](../STATUS.md). The human verifies the production Polar organization and payout eligibility and authorizes switching to production.

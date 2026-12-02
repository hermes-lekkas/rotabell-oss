<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Deployment and recovery

## Configure the app

Copy `.env.example` to `.env` in a fresh checkout. The default Compose app binds to `127.0.0.1` and PostgreSQL stays on the Compose network. Set a unique database password before initializing a shared installation.

For a public installation, terminate TLS at your ingress proxy, configure `ROTABELL_PUBLIC_URL`, and set distinct random values for `ROTABELL_SETUP_TOKEN` and `ROTABELL_ACTION_SECRET`. First-run setup requires the token on public hosts, external binds, and proxied deployments. Complete first-run setup as the operator. Supply a separate `ROTABELL_ADMIN_TOKEN` only if you use the headless operator API.

When a reverse proxy forwards requests, set `ROTABELL_TRUST_PROXY` to the comma-separated source IP addresses that Rotabell sees for your trusted proxy hops. At your public ingress, overwrite client-supplied forwarding headers with the client address, public host and protocol. Restrict direct access to Rotabell so traffic enters through that ingress. This lets sign-in use a separate rate-limit budget for each client address. If you have multiple workspaces with the same login email, sign in through the workspace link from the dashboard or enter the workspace ID.

Keep `.env`, backup files, provider URLs, and webhook paths in private storage. Exclude webhook paths and notification query strings from proxy access logs.

## Hosted signup email

Set `ROTABELL_HOSTED=true` and `ROTABELL_PUBLIC_URL` to enable hosted mode. Configure `ROTABELL_SIGNUP_SMTP_URL` with your relay's SMTP login and password and `ROTABELL_SIGNUP_SMTP_FROM` with your authorized sender. Use STARTTLS on port 587 or an `smtps://` URL on port 465. Disable link tracking for verification emails. Hosted signup opens when the sender is configured, and the first workspace is created when the owner completes the emailed verification link. The default global signup limit is 45 verification requests per hour. Change `ROTABELL_SIGNUP_EMAILS_PER_HOUR` to match your relay capacity.

SendPulse requires an authenticated sender domain. With a personal Gmail mailbox, configure `smtps://mailbox%40gmail.com:APP_PASSWORD@smtp.gmail.com:465` in the SMTP secret. Use your full mailbox address as the sender and generate a separate Google app password with spaces removed. Set `ROTABELL_SIGNUP_EMAILS_PER_HOUR=15` to reserve capacity for ordinary mail. [SendPulse setup](https://sendpulse.com/knowledge-base/smtp/setup-smtp-server) · [Google app passwords](https://support.google.com/accounts/answer/185833) · [Gmail sending limits](https://support.google.com/mail/answer/22839)

## Configure Polar billing

Create monthly and yearly products for each paid plan. Set the fixed prices to $29 and $290 for Team and $79 and $790 for Pro. Add matching EUR amounts of €29 and €290 for Team and €79 and €790 for Pro. Add the four product IDs, the Polar organization ID, and the organization access token as shown in `.env.example`. The token needs access to products, checkout sessions, customers, and customer portal sessions. Enable plan changes in the Polar customer portal.

Register `POST /api/v1/billing/polar/webhook` in Polar for `customer.state_changed`. Use the endpoint's signing secret in `ROTABELL_POLAR_WEBHOOK_SECRET`. Test signup, checkout, an upgrade, and a downgrade with `ROTABELL_POLAR_ENVIRONMENT=sandbox`. Use separate production products and secrets after verifying the production organization and its payout setup. Configure `ROTABELL_POLAR_ENVIRONMENT=production` when the production catalog is ready. [Polar webhook setup](https://polar.sh/docs/api-reference/webhooks/endpoints/create)

## Deploy to Google Cloud Run

Authenticate `gcloud` as a project operator and set `ROTABELL_GCP_PROJECT` and `ROTABELL_GCP_BILLING_ACCOUNT`. Deploy from a Git checkout. An archive can supply its revision through `ROTABELL_GCP_BUILD_TAG`. `ROTABELL_GCP_REGION` defaults to `europe-west1`. The deployment starts one continuously billed Cloud Run instance and a zonal PostgreSQL 17 instance. The deploy script checks billing account ownership before creating resources. [Cloud Run and Cloud SQL](https://docs.cloud.google.com/sql/docs/postgres/connect-instance-cloud-run)

```sh
./scripts/cloud/budget.sh
./scripts/cloud/deploy.sh
```

The initial deployment requires Cloud Run invocation permissions. For a public service, configure `ROTABELL_PUBLIC_URL` if using a custom host and set `ROTABELL_PUBLIC_INGRESS=true`. Keep provider passwords and keys in Secret Manager. The script maps `rotabell-signup-smtp-url`, `rotabell-polar-access-token`, `rotabell-polar-webhook-secret`, and `rotabell-telegram-bot-token` to their corresponding environment variables. If you change the Cloud Run service name, use that name as the secret prefix. Set non-secret provider IDs and sender addresses as environment variables before deployment. The script also adds a `_Default` Cloud Logging exclusion so Cloud Run request logs do not retain webhook keys in `/api/v1/integrations/<key>/events` or signed tokens in `/notification-action`.

Before opening a paid deployment, verify login and signup email, the sandbox checkout and customer portal, webhook replay, and alert delivery after one hour without requests. Set a production hostname and confirm your Polar account and catalog separately. Record the trial expiration before using Google Cloud credits.

## Check the worker from another service

Configure your external monitoring tool to call `GET /healthz` once a minute and alert on a non-200 response or a timeout. Use the equivalent `GET /api/v1/healthz` route on Cloud Run. Both return `503` when PostgreSQL is unavailable or the last completed tick is at least two minutes old. Set a timeout shorter than the probe interval. When a separate scheduler runs `POST /internal/tick`, use a dedicated `ROTABELL_TICK_TOKEN` and set `ROTABELL_TICK_INTERVAL_MS=0` on the app.

## Back up PostgreSQL

```sh
umask 077
docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > /private/backups/rotabell.dump
```

Replace `/private/backups` with a protected directory outside the checkout. Keep the dump and a protected copy of the environment settings. Confirm backups periodically by restoring into an isolated PostgreSQL instance.

## Restore a backup

Disable ingress and stop the app before a planned restore. Choose an unused database name to preserve the original database and allow the restored schema to migrate cleanly.

```sh
docker compose stop app
docker compose exec -T db sh -ec 'createdb -U "$POSTGRES_USER" rotabell_recovered'
docker compose exec -T db sh -ec 'pg_restore --exit-on-error --single-transaction -U "$POSTGRES_USER" -d rotabell_recovered' < /private/backups/rotabell.dump
```

Set `POSTGRES_DB=rotabell_recovered` in `.env` and replace `ROTABELL_ACTION_SECRET` to invalidate notification links issued before the restore. Start the app with ticking disabled so it can migrate the restored schema. Keep ingress disabled while invalidating restored sessions and integration keys.

```sh
ROTABELL_TICK_INTERVAL_MS=0 ROTABELL_TICK_TOKEN= docker compose up -d --no-deps app
# Run after the app has finished starting and applying migrations.
docker compose exec -T db sh -ec 'psql -v ON_ERROR_STOP=1 -1 -U "$POSTGRES_USER" -d rotabell_recovered' <<'SQL'
DELETE FROM sessions;
DELETE FROM signup_tokens;
UPDATE integration_keys SET revoked_at = statement_timestamp() WHERE revoked_at IS NULL;
SQL
```

Open the dashboard from the maintenance host. Review restored users, contact settings, incidents and pending escalations. Reissue keys for active integrations and update their senders. When it is safe to resume delivery, start the regular configuration and reopen ingress.

```sh
docker compose up -d --wait
curl --fail http://127.0.0.1:3000/healthz
```

Check on-call coverage, incident history, and contact settings.

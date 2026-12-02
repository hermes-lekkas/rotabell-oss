<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Rotabell

Rotabell is a self-hostable on-call and alert-escalation tool. Connect the monitoring you already run, page the current on-call responder, and follow the incident from its first alert through acknowledgement and resolution.

- Run rotating schedules in local time (DST-safe), with temporary overrides and repeatable escalation policies.
- Deduplicate incoming alerts from Alertmanager, Grafana, Uptime Kuma, n8n, or Home Assistant, and track every delivery attempt in the incident timeline.
- Send pages with signed acknowledge/resolve actions through Slack, Discord, SMTP email, Web Push (PWA), Telegram, and optional Twilio SMS/voice.
- Migrate existing schedules and escalation policies with built-in Grafana OnCall and Opsgenie importers.

## Hosted Cloud (Flat Team Pricing)

Don't want to self-host? Start on the managed cloud at **[rotabell-592583163106.europe-west1.run.app](https://rotabell-592583163106.europe-west1.run.app)** — flat pricing per organization, not per seat:

| Plan | Price | Users | Services | Incident history | Channels |
| --- | --- | --- | --- | --- | --- |
| **Free** | $0 / €0 | Up to 3 | Up to 5 | 30 days | Slack, Discord, Email, Web Push |
| **Team** | $29 or €29 / mo ($290 / €290 / yr) | Up to 10 | Unlimited | 1 year | Slack, Discord, Email, Web Push |
| **Pro** *(coming soon)* | $79 or €79 / mo ($790 / €790 / yr) | Up to 30 | Unlimited | 1 year | Everything in Team + Phone calls & SMS |

## Self-Hosted Quickstart

Install Docker with the Compose plugin, then run these commands from the repository root.

```sh
docker compose up --build --wait
curl --fail http://127.0.0.1:3000/healthz
```

`/healthz` returns `{"status":"ok"}` when PostgreSQL is reachable and the worker has completed a recent tick. The app applies migrations on startup. Compose listens on localhost and keeps PostgreSQL on its internal network. `docker compose down` stops both services and keeps the database volume.

Open `http://127.0.0.1:3000` to create the first workspace and send a test alert. To receive it in Telegram, configure your bot token in `.env` before starting Compose. The wizard can link your private chat or use a chat ID you already know.

## Documentation and contributing

Read the [documentation](docs/index.md) or open `/docs/` on a running instance. See [Contributing](CONTRIBUTING.md) for local development and [Status](docs/STATUS.md) for current checkpoints.

Rotabell is licensed under [AGPL-3.0-only](LICENSE).

<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Rotabell documentation

Rotabell receives alerts from your monitoring tools, finds the right on-call responders, and retries or escalates until someone acknowledges the incident.

## First page in five steps

1. Install Docker with its Compose plugin. Clone the Rotabell repository and open its directory.
2. Keep the default local bind address. If you have a Telegram bot, set `ROTABELL_TELEGRAM_BOT_TOKEN` in `.env`. Open the bot in Telegram and press **Start**.
3. Run `docker compose up --build --wait` and open `http://127.0.0.1:3000`.
4. Create your workspace and team. Connect Telegram with the private link or a known chat ID. Create a service and copy the webhook URL.
5. Click **Send test alert**. Confirm that the page arrives, open the test incident, and acknowledge it.

An external probe can check the app with `curl --fail http://127.0.0.1:3000/healthz`.

## Connect your tools

- [Uptime Kuma, Grafana, and Alertmanager](integrations/monitoring.md)
- [Home Assistant and n8n](integrations/generic.md)
- [Telegram, Slack, Discord, SMTP, and web push](integrations/delivery.md)
- [Deployment, backup, and recovery](deployment.md)
- [Migrate from Grafana OnCall](migration/grafana-oncall.md) or [Opsgenie](migration/opsgenie.md)

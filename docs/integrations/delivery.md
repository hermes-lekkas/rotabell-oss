<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Notification channels

Set `ROTABELL_PUBLIC_URL` to the URL responders can open and `ROTABELL_ACTION_SECRET` to a separate random secret to include signed acknowledgement and resolution actions. Rotabell asks for confirmation before either action changes an incident.

| Channel | App configuration | Contact destination |
| --- | --- | --- |
| `telegram` | `ROTABELL_TELEGRAM_BOT_TOKEN` | Private chat ID, group ID, or channel username. Start the bot in a private chat before paging it. |
| `slack` | Incoming webhook created in Slack | The Slack incoming webhook URL. |
| `discord` | Incoming webhook created in Discord | The Discord webhook URL. Add `thread_id` for a specific thread. |
| `email` | `ROTABELL_SMTP_URL` and `ROTABELL_SMTP_FROM` | One email address. SMTP uses TLS or STARTTLS. |
| `web-push` | `ROTABELL_VAPID_SUBJECT`, `ROTABELL_VAPID_PUBLIC_KEY`, and `ROTABELL_VAPID_PRIVATE_KEY` | The browser's JSON push subscription, including `endpoint` and `keys`. |
| `sms` | `ROTABELL_TWILIO_ACCOUNT_SID`, `ROTABELL_TWILIO_AUTH_TOKEN`, `ROTABELL_TWILIO_FROM_NUMBER`, and `ROTABELL_PUBLIC_URL` | Verified E.164 phone number in a supported country (Pro plan in hosted mode). Point your Twilio SMS webhook to `POST /api/v1/twilio/sms/inbound` to support `ACK` replies. |
| `voice` | Same Twilio credentials as `sms` | Verified E.164 phone number in a supported country (Pro plan in hosted mode). Calls prompt responders to press `1` to acknowledge or `2` to escalate immediately. |

Set lower contact priorities for the channels to try first. A successful send ends delivery for that recipient and policy step. A temporary provider error can be retried up to three total attempts, and an unavailable contact can fall through to the next configured channel. View delivery attempts from the incident's notification log.

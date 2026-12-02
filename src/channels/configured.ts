// SPDX-License-Identifier: AGPL-3.0-only

import type { ActionLinks } from "../api/notification-actions.js";
import type { DeliveryChannel } from "../engine/delivery.js";
import { discordChannel } from "./discord.js";
import { connectSmtp, emailChannel } from "./email.js";
import { slackChannel } from "./slack.js";
import { telegramChannel } from "./telegram.js";
import { webPushChannel } from "./web-push.js";

export function configuredChannels(env: NodeJS.ProcessEnv, actions?: ActionLinks) {
  const channels = new Map<string, DeliveryChannel>([["slack", slackChannel(actions)], ["discord", discordChannel(actions)]]);
  if (env.ROTABELL_TELEGRAM_BOT_TOKEN) channels.set("telegram", telegramChannel(env.ROTABELL_TELEGRAM_BOT_TOKEN, actions));
  const { ROTABELL_SMTP_URL, ROTABELL_SMTP_FROM, ROTABELL_VAPID_SUBJECT, ROTABELL_VAPID_PUBLIC_KEY, ROTABELL_VAPID_PRIVATE_KEY } = env;
  if (ROTABELL_SMTP_URL && ROTABELL_SMTP_FROM) channels.set("email", emailChannel(ROTABELL_SMTP_FROM, connectSmtp(ROTABELL_SMTP_URL), actions));
  if (ROTABELL_VAPID_SUBJECT && ROTABELL_VAPID_PUBLIC_KEY && ROTABELL_VAPID_PRIVATE_KEY) {
    channels.set("web-push", webPushChannel({ subject: ROTABELL_VAPID_SUBJECT, publicKey: ROTABELL_VAPID_PUBLIC_KEY,
      privateKey: ROTABELL_VAPID_PRIVATE_KEY }, actions));
  }
  return channels;
}

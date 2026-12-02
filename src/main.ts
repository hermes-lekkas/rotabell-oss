// SPDX-License-Identifier: AGPL-3.0-only

import { isIP } from "node:net";
import { buildApp } from "./app.js";
import { installFrontend } from "./api/frontend.js";
import { isLoopbackHost } from "./api/http.js";
import { installEngine } from "./api/runtime.js";
import { createActionLinks } from "./api/notification-actions.js";
import { signupSmtp } from "./api/signup.js";
import { configuredChannels } from "./channels/configured.js";
import { connectSmtp } from "./channels/email.js";
import { configuredTwilio } from "./channels/twilio.js";
import { migrateDatabase } from "./db/migrate.js";
import { createPool, readPort } from "./db/pool.js";
import { checkWorker } from "./engine/heartbeat.js";
import { systemClock } from "./engine/incidents.js";
import { configuredPolar } from "./hosting/polar.js";

async function main() {
  const port = readPort(process.env.PORT ?? "3000");
  const interval = process.env.ROTABELL_TICK_INTERVAL_MS ?? "1000";
  const intervalMs = Number(interval);
  if (!/^\d+$/.test(interval) || intervalMs > 60_000) throw new Error("ROTABELL_TICK_INTERVAL_MS must be between 0 and 60000");
  const trustedProxies = (process.env.ROTABELL_TRUST_PROXY ?? "").split(",").map((address) => address.trim()).filter(Boolean);
  if (trustedProxies.some((address) => !isIP(address))) throw new Error("ROTABELL_TRUST_PROXY must contain only explicit IP addresses");
  const listenHost = process.env.HOST ?? "127.0.0.1";
  // Compose supplies the published address because its internal listener always binds to all interfaces.
  const exposedHost = process.env.ROTABELL_COMPOSE_BIND || listenHost;
  const pool = createPool();
  const app = buildApp(() => checkWorker(pool, systemClock), true, trustedProxies);
  const { ROTABELL_PUBLIC_URL, ROTABELL_ACTION_SECRET } = process.env;
  const publicOrigin = ROTABELL_PUBLIC_URL ? URL.parse(ROTABELL_PUBLIC_URL)?.origin : undefined;
  const hosted = process.env.ROTABELL_HOSTED === "true";
  const billing = hosted ? configuredPolar(process.env, publicOrigin) : undefined;
  const billingPool = billing ? createPool(process.env, 2) : undefined;
  const signupLimit = Number(process.env.ROTABELL_SIGNUP_EMAILS_PER_HOUR ?? "45");
  if (hosted && (!Number.isSafeInteger(signupLimit) || signupLimit < 1)) throw new Error("ROTABELL_SIGNUP_EMAILS_PER_HOUR must be a positive integer");
  const { ROTABELL_SIGNUP_SMTP_FROM, ROTABELL_SIGNUP_SMTP_URL } = process.env;
  const signupMailer = hosted && ROTABELL_SIGNUP_SMTP_FROM && ROTABELL_SIGNUP_SMTP_URL
    ? signupSmtp(ROTABELL_SIGNUP_SMTP_FROM, ROTABELL_SIGNUP_SMTP_URL) : undefined;
  const actions = ROTABELL_PUBLIC_URL && ROTABELL_ACTION_SECRET
    ? createActionLinks(ROTABELL_PUBLIC_URL, ROTABELL_ACTION_SECRET, systemClock) : undefined;
  const channels = configuredChannels(process.env, actions);
  const twilio = configuredTwilio(process.env, publicOrigin);
  const dailyLimit = Number(process.env.ROTABELL_TWILIO_DAILY_LIMIT ?? "50");
  if (!Number.isSafeInteger(dailyLimit) || dailyLimit < 1) throw new Error("ROTABELL_TWILIO_DAILY_LIMIT must be a positive integer");
  const monthlySpendAlertEur = process.env.ROTABELL_TWILIO_MONTHLY_ALERT_EUR ? Number(process.env.ROTABELL_TWILIO_MONTHLY_ALERT_EUR) : undefined;
  const alertSmtpUrl = process.env.ROTABELL_SMTP_URL || ROTABELL_SIGNUP_SMTP_URL;
  const alertSmtpFrom = process.env.ROTABELL_SMTP_FROM || ROTABELL_SIGNUP_SMTP_FROM;
  const sendAlertEmail = alertSmtpUrl && alertSmtpFrom ? connectSmtp(alertSmtpUrl) : undefined;
  const operatorEmail = process.env.ROTABELL_OPERATOR_ALERT_EMAIL || alertSmtpFrom;
  installEngine(app, { pool, intervalMs, actions, channels, publicOrigin,
    hosted, signupMailer, signupLimit, billing, billingPool, twilio,
    phoneAlerts: {
      dailyLimit,
      monthlySpendAlertEur,
      async onOrgWarning(organizationId, threshold, summary) {
        app.log.warn({ organizationId, threshold, ...summary }, "Organization reached phone credit warning threshold");
        if (!sendAlertEmail || !alertSmtpFrom) return;
        const { rows: admins } = await pool.query<{ email: string }>(
          "SELECT email FROM users WHERE organization_id = $1 AND role = 'admin'", [organizationId],
        );
        const subject = `Rotabell phone credits ${threshold}% used (${summary.month})`;
        const text = `Your workspace has used ${summary.used} of ${summary.pool} phone/SMS credits in ${summary.month} (${summary.remaining} remaining). Chat, email, and web push notifications continue unaffected.`;
        await Promise.all(admins.map(({ email }) => sendAlertEmail({ from: alertSmtpFrom, to: email, subject, text }).catch(() => undefined)));
      },
      async onMonthlySpendExceeded(month, totalCostEur, thresholdEur) {
        app.log.warn({ month, totalCostEur, thresholdEur }, "Monthly Twilio spend alert threshold exceeded");
        if (!sendAlertEmail || !alertSmtpFrom || !operatorEmail) return;
        await sendAlertEmail({
          from: alertSmtpFrom, to: operatorEmail,
          subject: `Rotabell Twilio monthly cost alert (${month})`,
          text: `Estimated Twilio spend for ${month} reached €${totalCostEur.toFixed(2)} (threshold: €${thresholdEur.toFixed(2)}).`,
        }).catch(() => undefined);
      },
    },
    browser: { telegramConfigured: channels.has("telegram"), vapidPublicKey: channels.has("web-push") ? process.env.ROTABELL_VAPID_PUBLIC_KEY : undefined },
    telegramBotToken: process.env.ROTABELL_TELEGRAM_BOT_TOKEN,
    setupToken: process.env.ROTABELL_SETUP_TOKEN,
    requiresSetupToken: trustedProxies.length > 0 || !isLoopbackHost(exposedHost),
    adminToken: process.env.ROTABELL_ADMIN_TOKEN, tickToken: process.env.ROTABELL_TICK_TOKEN });
  installFrontend(app);
  app.addHook("onClose", async () => { await Promise.all([pool.end(), billingPool?.end()]); });
  pool.on("error", (error) => app.log.error({ message: error.message }, "Idle database connection failed"));
  billingPool?.on("error", () => app.log.warn("Idle billing database connection failed"));

  try {
    await migrateDatabase(pool);
    await app.listen({ host: listenHost, port });
  } catch (error) {
    await app.close();
    throw error;
  }

  const stop = () => {
    void app.close().catch((error: unknown) => {
      app.log.error({ err: error }, "Shutdown failed");
      process.exitCode = 1;
    });
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Rotabell could not start");
  process.exitCode = 1;
});

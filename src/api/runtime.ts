// SPDX-License-Identifier: AGPL-3.0-only

import cookie from "@fastify/cookie";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import type { Channels } from "../engine/delivery.js";
import { systemClock } from "../engine/incidents.js";
import type { Clock } from "../engine/incidents.js";
import { tick } from "../engine/worker.js";
import type { BillingProvider } from "../hosting/polar.js";
import { registerBillingWebhook } from "./billing-webhook.js";
import { registerControl } from "./control.js";
import type { BrowserOptions } from "./dashboard.js";
import { requireBearer } from "./http.js";
import { registerIngest } from "./ingress.js";
import { registerNotificationActions } from "./notification-actions.js";
import type { ActionLinks } from "./notification-actions.js";
import { createPhoneActionPreparer, registerTwilioWebhooks } from "./phone.js";
import { registerSessions } from "./sessions.js";
import type { SignupMailer } from "./signup.js";
import { twilioSmsChannel, twilioVoiceChannel } from "../channels/twilio.js";
import type { TwilioConfig } from "../channels/twilio.js";
import { createPhoneAuthorizer } from "../hosting/credits.js";
import type { CreditAlertHook } from "../hosting/credits.js";

export function installEngine(app: FastifyInstance, options: {
  pool: Pool; clock?: Clock; channels?: Channels; adminToken?: string; tickToken?: string; intervalMs?: number; webhookLimit?: number;
  actions?: ActionLinks;
  publicOrigin?: string;
  browser?: BrowserOptions;
  telegramBotToken?: string;
  setupToken?: string;
  requiresSetupToken?: boolean;
  hosted?: boolean;
  signupMailer?: SignupMailer;
  signupLimit?: number;
  billing?: BillingProvider;
  billingPool?: Pool;
  twilio?: TwilioConfig;
  twilioTransport?: typeof fetch;
  sendPhoneOtp?: (phone: string, code: string) => Promise<boolean>;
  phoneAlerts?: CreditAlertHook;
}) {
  const { pool, clock = systemClock, adminToken, tickToken, intervalMs = 0, webhookLimit = 120 } = options;
  const channels = new Map(options.channels);
  if (options.twilio) {
    const authorize = createPhoneAuthorizer(pool, clock, !!options.hosted, options.phoneAlerts);
    const prepareAction = createPhoneActionPreparer(pool, clock);
    const hooks = { transport: options.twilioTransport, authorize, prepareAction };
    if (!channels.has("sms")) channels.set("sms", twilioSmsChannel(options.twilio, hooks));
    if (!channels.has("voice")) channels.set("voice", twilioVoiceChannel(options.twilio, hooks));
  }
  const run = () => tick(pool, clock, channels);
  app.register(cookie);
  app.register(registerSessions, { prefix: "/api/v1", pool, clock, publicOrigin: options.publicOrigin,
    setupToken: options.setupToken, requiresSetupToken: options.requiresSetupToken, hosted: options.hosted,
    signupMailer: options.signupMailer, signupLimit: options.signupLimit });
  registerIngest(app, pool, clock, webhookLimit);
  if (options.actions) app.register(registerNotificationActions, { pool, clock, actions: options.actions });
  if (options.twilio) app.register(registerTwilioWebhooks, { pool, clock, twilio: options.twilio });
  const billing = options.hosted ? options.billing : undefined;
  const billingPool = options.billingPool ?? pool;
  if (billing) app.register(registerBillingWebhook, { pool: billingPool, clock, billing });
  app.register(registerControl, { prefix: "/api/v1/admin", pool, clock, token: options.hosted ? undefined : adminToken,
    browser: { ...options.browser, billingConfigured: !!billing, twilioConfigured: !!(options.twilio || options.sendPhoneOtp),
      topupConfigured: !!(billing?.topups && Object.keys(billing.topups).length) },
    telegramBotToken: options.telegramBotToken, hosted: options.hosted, billing, billingPool,
    twilio: options.twilio, sendPhoneOtp: options.sendPhoneOtp, phoneDailyLimit: options.phoneAlerts?.dailyLimit });
  if (tickToken) app.post("/internal/tick", { onRequest: requireBearer(tickToken) }, async () => ({ processed: await run() }));

  if (intervalMs > 0) {
    let timer: ReturnType<typeof setInterval> | undefined;
    let active: Promise<unknown> | undefined;
    app.addHook("onReady", async () => {
      timer = setInterval(() => {
        if (active) return;
        active = run().catch((error: unknown) => app.log.error({ err: error }, "Escalation tick failed"))
          .finally(() => { active = undefined; });
      }, intervalMs);
      timer.unref();
    });
    app.addHook("preClose", async () => {
      clearInterval(timer);
      await active;
    });
  }
}

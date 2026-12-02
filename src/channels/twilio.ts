// SPDX-License-Identifier: AGPL-3.0-only

import { createHmac, timingSafeEqual } from "node:crypto";
import type { DeliveryChannel, DeliveryMessage, DeliveryOutcome } from "../engine/delivery.js";
import { invalidDestination, providerFailure, text } from "./http.js";
import { parseSupportedPhone } from "./phone-pricing.js";
import type { CountryPricing, PhoneChannel } from "./phone-pricing.js";

export interface TwilioConfig {
  accountSid: string;
  authToken: string;
  fromNumber: string;
  publicOrigin: string;
}

export interface PreparedPhoneAction {
  token: string;
  shortCode: string;
}

export interface PhoneGuardResult {
  allowed: true;
  country: CountryPricing;
  recordSent(receiptId?: string): Promise<void>;
}

export type PhoneAuthorization = PhoneGuardResult | { allowed: false; errorCode: string };

export interface TwilioChannelHooks {
  transport?: typeof fetch;
  authorize?: (message: DeliveryMessage, channel: PhoneChannel, phone: string, country: CountryPricing) => Promise<PhoneAuthorization>;
  prepareAction?: (message: DeliveryMessage, channel: PhoneChannel, phone: string) => Promise<PreparedPhoneAction>;
}

export function escapeXml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;").replaceAll("'", "&apos;");
}

export function twimlSay(message: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Say voice="alice">${escapeXml(message)}</Say></Response>`;
}

export function twimlMessage(message: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Message>${escapeXml(message)}</Message></Response>`;
}

export function twimlGatherPrompt(serviceName: string, title: string, gatherUrl: string): string {
  const prompt = `Rotabell alert for ${serviceName}. ${title}. Press 1 to acknowledge. Press 2 to escalate.`;
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Gather numDigits="1" timeout="10" action="${escapeXml(gatherUrl)}" method="POST"><Say voice="alice">${escapeXml(prompt)}</Say></Gather><Say voice="alice">No input received. Goodbye.</Say></Response>`;
}

export function signTwilioRequest(authToken: string, url: string, params: Record<string, string>): string {
  const sorted = Object.keys(params).sort();
  let payload = url;
  for (const key of sorted) payload += key + (params[key] ?? "");
  return createHmac("sha1", authToken).update(payload, "utf8").digest("base64");
}

export function verifyTwilioSignature(authToken: string, url: string, params: Record<string, string>, signature: string): boolean {
  if (!signature) return false;
  const expected = Buffer.from(signTwilioRequest(authToken, url, params), "utf8");
  const supplied = Buffer.from(signature, "utf8");
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}

export async function postTwilioForm(config: TwilioConfig, resource: "Messages.json" | "Calls.json",
  params: Record<string, string>, signal: AbortSignal, transport: typeof fetch = fetch): Promise<DeliveryOutcome> {
  const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(config.accountSid)}/${resource}`;
  const auth = Buffer.from(`${config.accountSid}:${config.authToken}`).toString("base64");
  try {
    const response = await transport(url, {
      method: "POST",
      redirect: "error",
      signal,
      headers: {
        authorization: `Basic ${auth}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(params).toString(),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return providerFailure(response.status, Number(response.headers.get("retry-after")) || undefined);
    }
    const data = await response.json() as { sid?: string };
    return data.sid ? { status: "sent", receiptId: data.sid } : { status: "uncertain", errorCode: "invalid_response" };
  } catch {
    return { status: "uncertain", errorCode: "network_error" };
  }
}

export function configuredTwilio(env: NodeJS.ProcessEnv, publicOrigin?: string): TwilioConfig | undefined {
  const accountSid = env.ROTABELL_TWILIO_ACCOUNT_SID?.trim();
  const authToken = env.ROTABELL_TWILIO_AUTH_TOKEN?.trim();
  const fromNumber = env.ROTABELL_TWILIO_FROM_NUMBER?.trim();
  if (!accountSid && !authToken && !fromNumber) return undefined;
  if (!accountSid || !authToken || !fromNumber || !publicOrigin) {
    throw new Error("Configure ROTABELL_TWILIO_ACCOUNT_SID, ROTABELL_TWILIO_AUTH_TOKEN, ROTABELL_TWILIO_FROM_NUMBER, and ROTABELL_PUBLIC_URL");
  }
  return { accountSid, authToken, fromNumber, publicOrigin };
}

function makeTwilioChannel(channel: PhoneChannel, config: TwilioConfig, hooks: TwilioChannelHooks = {}): DeliveryChannel {
  const transport = hooks.transport ?? fetch;
  return {
    replaySafe: false,
    async send(message) {
      let parsed: { phone: string; country: CountryPricing };
      try { parsed = parseSupportedPhone(message.destination); }
      catch { return invalidDestination; }

      const auth = hooks.authorize
        ? await hooks.authorize(message, channel, parsed.phone, parsed.country)
        : { allowed: true as const, country: parsed.country, recordSent: async () => undefined };
      if (!auth.allowed) return { status: "permanent", errorCode: auth.errorCode };

      const action = hooks.prepareAction ? await hooks.prepareAction(message, channel, parsed.phone) : undefined;
      const params: Record<string, string> = channel === "sms"
        ? {
            To: parsed.phone,
            From: config.fromNumber,
            Body: action
              ? `Rotabell ${text(message)}. Reply ACK ${action.shortCode} to acknowledge.`
              : `Rotabell ${text(message)}.`,
          }
        : {
            To: parsed.phone,
            From: config.fromNumber,
            Url: action
              ? new URL(`/api/v1/twilio/voice/twiml/${encodeURIComponent(action.token)}`, config.publicOrigin).href
              : new URL("/api/v1/twilio/voice/twiml/default", config.publicOrigin).href,
            Method: "POST",
          };

      const outcome = await postTwilioForm(config, channel === "sms" ? "Messages.json" : "Calls.json", params, message.signal, transport);
      if (outcome.status === "sent") await auth.recordSent(outcome.receiptId);
      return outcome;
    },
  };
}

export function twilioSmsChannel(config: TwilioConfig, hooks: TwilioChannelHooks = {}): DeliveryChannel {
  return makeTwilioChannel("sms", config, hooks);
}

export function twilioVoiceChannel(config: TwilioConfig, hooks: TwilioChannelHooks = {}): DeliveryChannel {
  return makeTwilioChannel("voice", config, hooks);
}

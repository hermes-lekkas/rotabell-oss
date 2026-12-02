// SPDX-License-Identifier: AGPL-3.0-only

import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import {
  DEFAULT_DAILY_PHONE_LIMIT,
  TOPUP_PACKS,
  parseSupportedPhone,
  supportedCountries,
} from "../channels/phone-pricing.js";
import type { PhoneChannel } from "../channels/phone-pricing.js";
import {
  postTwilioForm,
  twimlGatherPrompt,
  twimlMessage,
  twimlSay,
  verifyTwilioSignature,
} from "../channels/twilio.js";
import type { PreparedPhoneAction, TwilioConfig } from "../channels/twilio.js";
import { transact } from "../db/transaction.js";
import type { DeliveryMessage } from "../engine/delivery.js";
import { escalateIncidentNow, setIncidentState } from "../engine/incidents.js";
import type { Clock } from "../engine/incidents.js";
import { readPhoneCredits } from "../hosting/credits.js";
import { readPlan } from "../hosting/plans.js";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

export function createPhoneActionPreparer(pool: Pool, clock: Clock, ttlMs = 86_400_000) {
  return async function prepareAction(message: DeliveryMessage, channel: PhoneChannel, phone: string): Promise<PreparedPhoneAction> {
    const token = randomBytes(24).toString("base64url");
    const shortCode = String(randomInt(1000, 10000));
    const expiresAt = new Date(clock.now().getTime() + ttlMs);
    await pool.query(`INSERT INTO phone_action_tokens
      (token_hash, organization_id, incident_id, user_id, generation, channel, phone_e164, short_code, expires_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [hash(token), message.organizationId, message.incidentId, message.userId, message.generation, channel, phone, shortCode, expiresAt]);
    return { token, shortCode };
  };
}

function xml(reply: FastifyReply, body: string) {
  return reply.header("cache-control", "no-store").type("application/xml; charset=utf-8").send(body);
}

function formParams(body: unknown): Record<string, string> {
  if (typeof body !== "string") return {};
  const params: Record<string, string> = {};
  for (const [key, value] of new URLSearchParams(body)) params[key] = value;
  return params;
}

function checkTwilioAuth(config: TwilioConfig, request: FastifyRequest, params: Record<string, string>): boolean {
  const sig = typeof request.headers["x-twilio-signature"] === "string" ? request.headers["x-twilio-signature"] : "";
  const fullUrl = new URL(request.url, config.publicOrigin).href;
  return verifyTwilioSignature(config.authToken, fullUrl, params, sig);
}

export async function registerTwilioWebhooks(app: FastifyInstance, { pool, clock, twilio }: {
  pool: Pool; clock: Clock; twilio: TwilioConfig;
}) {
  app.removeContentTypeParser("application/x-www-form-urlencoded");
  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 16 * 1024 }, (_req, body, done) => done(null, body));

  app.post<{ Params: { token: string }; Body: string }>("/api/v1/twilio/voice/twiml/:token", async (request, reply) => {
    const params = formParams(request.body);
    if (!checkTwilioAuth(twilio, request, params)) return reply.code(403).send({ error: "Invalid Twilio signature" });
    const now = clock.now();
    const { rows: [row] } = await pool.query<{ title: string; service_name: string; state: string }>(`
      SELECT i.title, s.name AS service_name, i.state
      FROM phone_action_tokens t
      JOIN incidents i ON (i.organization_id, i.id) = (t.organization_id, t.incident_id)
      JOIN services s ON (s.organization_id, s.id) = (i.organization_id, i.service_id)
      WHERE t.token_hash = $1 AND t.channel = 'voice' AND t.expires_at > $2`, [hash(request.params.token), now]);
    if (!row) return xml(reply, twimlSay("This Rotabell alert link has expired. Goodbye."));
    if (row.state !== "triggered") return xml(reply, twimlSay(`This incident is already ${row.state}. Goodbye.`));
    const gatherUrl = new URL(`/api/v1/twilio/voice/gather/${encodeURIComponent(request.params.token)}`, twilio.publicOrigin).href;
    return xml(reply, twimlGatherPrompt(row.service_name, row.title, gatherUrl));
  });

  app.post<{ Params: { token: string }; Body: string }>("/api/v1/twilio/voice/gather/:token", async (request, reply) => {
    const params = formParams(request.body);
    if (!checkTwilioAuth(twilio, request, params)) return reply.code(403).send({ error: "Invalid Twilio signature" });
    const now = clock.now();
    const tokenHash = hash(request.params.token);
    const { rows: [action] } = await pool.query<{
      organization_id: string; incident_id: string; user_id: string; generation: number;
    }>(`SELECT organization_id, incident_id, user_id, generation
      FROM phone_action_tokens
      WHERE token_hash = $1 AND channel = 'voice' AND expires_at > $2 AND used_at IS NULL`, [tokenHash, now]);
    if (!action) return xml(reply, twimlSay("This Rotabell alert has expired or was already handled. Goodbye."));

    const digits = (params.Digits ?? "").trim();
    if (digits === "1") {
      const changed = await setIncidentState(pool, clock, action.organization_id, action.incident_id, "acknowledged", {
        generation: action.generation, userId: action.user_id,
      });
      await pool.query("UPDATE phone_action_tokens SET used_at = $2 WHERE token_hash = $1", [tokenHash, now]);
      return xml(reply, twimlSay(changed ? "Incident acknowledged. Goodbye." : "This alert belongs to an earlier escalation. Goodbye."));
    }
    if (digits === "2") {
      const escalated = await escalateIncidentNow(pool, clock, action.organization_id, action.incident_id, {
        generation: action.generation, userId: action.user_id, source: "voice",
      });
      await pool.query("UPDATE phone_action_tokens SET used_at = $2 WHERE token_hash = $1", [tokenHash, now]);
      return xml(reply, twimlSay(escalated ? "Escalating to the next responder. Goodbye." : "Incident is no longer open. Goodbye."));
    }
    return xml(reply, twimlSay("Invalid input. Goodbye."));
  });

  app.post<{ Body: string }>("/api/v1/twilio/sms/inbound", async (request, reply) => {
    const params = formParams(request.body);
    if (!checkTwilioAuth(twilio, request, params)) return reply.code(403).send({ error: "Invalid Twilio signature" });
    const from = (params.From ?? "").trim();
    const body = (params.Body ?? "").trim();
    if (!from || !body) return xml(reply, twimlMessage("Rotabell: reply ACK or the 4-digit code to acknowledge."));

    const codeMatch = /\b(\d{4})\b/.exec(body);
    const looksLikeAck = /^(ack|1|yes)\b/i.test(body) || !!codeMatch;
    if (!looksLikeAck) return xml(reply, twimlMessage("Rotabell: reply ACK or the 4-digit alert code to acknowledge."));

    const now = clock.now();
    const { rows: [action] } = await pool.query<{
      token_hash: string; organization_id: string; incident_id: string; user_id: string; generation: number;
    }>(`SELECT t.token_hash, t.organization_id, t.incident_id, t.user_id, t.generation
      FROM phone_action_tokens t
      JOIN incidents i ON (i.organization_id, i.id) = (t.organization_id, t.incident_id)
      WHERE t.phone_e164 = $1 AND t.channel = 'sms' AND t.expires_at > $2 AND t.used_at IS NULL
        AND i.state = 'triggered' AND ($3::text IS NULL OR t.short_code = $3)
      ORDER BY t.expires_at DESC LIMIT 1`, [from, now, codeMatch?.[1] ?? null]);
    if (!action) return xml(reply, twimlMessage("Rotabell: no open incident matched your reply."));

    const changed = await setIncidentState(pool, clock, action.organization_id, action.incident_id, "acknowledged", {
      generation: action.generation, userId: action.user_id,
    });
    await pool.query("UPDATE phone_action_tokens SET used_at = $2 WHERE token_hash = $1", [action.token_hash, now]);
    return xml(reply, twimlMessage(changed ? "Rotabell: incident acknowledged." : "Rotabell: incident was already updated."));
  });
}

const startVerifyInput = z.object({
  phone: z.string().min(8).max(32),
  countryCode: z.string().length(2).optional(),
});

const confirmVerifyInput = z.object({
  verificationId: z.uuid(),
  code: z.string().regex(/^\d{6}$/),
  channels: z.array(z.enum(["sms", "voice"])).min(1).max(2).default(["sms", "voice"]),
  priority: z.int().min(0).max(65535).default(0),
});

export function registerPhoneRoutes(app: FastifyInstance, options: {
  pool: Pool; clock: Clock; orgPath: string; hosted?: boolean; twilio?: TwilioConfig;
  sendOtp?: (phone: string, code: string) => Promise<boolean>; dailyLimit?: number;
}) {
  const { pool, clock, orgPath, hosted = false, twilio, dailyLimit = DEFAULT_DAILY_PHONE_LIMIT } = options;
  const sendOtp = options.sendOtp ?? (twilio
    ? async (phone: string, code: string) => {
      const outcome = await postTwilioForm(twilio, "Messages.json", {
        To: phone, From: twilio.fromNumber, Body: `Your Rotabell phone verification code is ${code}. It expires in 10 minutes.`,
      }, AbortSignal.timeout(10_000));
      return outcome.status === "sent";
    }
    : undefined);

  app.get<{ Params: { organizationId: string } }>(`${orgPath}/phone/credits`, async ({ params }, reply) => {
    const summary = await readPhoneCredits(pool, params.organizationId, clock.now(), hosted, dailyLimit);
    return reply.send({
      ...summary,
      phoneEnabled: !hosted || summary.plan === "pro",
      twilioConfigured: !!sendOtp,
      countries: supportedCountries,
      topupPacks: TOPUP_PACKS,
    });
  });

  app.post<{ Params: { organizationId: string; userId: string } }>(`${orgPath}/users/:userId/phone/verify/start`, { bodyLimit: 1024 }, async (request, reply) => {
    const { organizationId, userId } = request.params;
    if (hosted && await readPlan(pool, organizationId) !== "pro") {
      return reply.code(403).send({ error: "Phone calls and SMS require the Pro plan" });
    }
    if (!sendOtp) return reply.code(503).send({ error: "Phone and SMS delivery is not configured on this instance" });

    const input = startVerifyInput.parse(request.body);
    let parsed;
    try { parsed = parseSupportedPhone(input.phone, input.countryCode); }
    catch (error) { return reply.code(400).send({ error: (error as Error).message }); }

    const now = clock.now();
    const hourAgo = new Date(now.getTime() - 3_600_000);
    const code = String(randomInt(100000, 1000000));
    const expiresAt = new Date(now.getTime() + 600_000);

    const created = await transact(pool, async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`rotabell-otp:${organizationId}`]);
      const { rows: [counts] } = await client.query<{ org_count: number; user_count: number }>(`
        SELECT count(*)::int AS org_count,
          count(*) FILTER (WHERE user_id = $2)::int AS user_count
        FROM phone_verifications WHERE organization_id = $1 AND created_at >= $3`, [organizationId, userId, hourAgo]);
      if ((counts?.org_count ?? 0) >= 8 || (counts?.user_count ?? 0) >= 3) return null;
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO phone_verifications
        (organization_id, user_id, phone_e164, code_hash, expires_at, created_at)
        VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [organizationId, userId, parsed.phone, hash(code), expiresAt, now]);
      return row ?? null;
    });
    if (!created) return reply.code(429).send({ error: "Too many phone verification requests. Try again in an hour." });

    const delivered = await sendOtp(parsed.phone, code);
    if (!delivered) return reply.code(502).send({ error: "Could not send the verification SMS. Check the number and try again." });
    return reply.code(202).send({ verificationId: created.id, country: parsed.country.code, expiresAt: expiresAt.toISOString() });
  });

  app.post<{ Params: { organizationId: string; userId: string } }>(`${orgPath}/users/:userId/phone/verify/confirm`, { bodyLimit: 1024 }, async (request, reply) => {
    const { organizationId, userId } = request.params;
    if (hosted && await readPlan(pool, organizationId) !== "pro") {
      return reply.code(403).send({ error: "Phone calls and SMS require the Pro plan" });
    }
    const input = confirmVerifyInput.parse(request.body);
    const now = clock.now();
    const supplied = Buffer.from(hash(input.code), "hex");

    const outcome = await transact(pool, async (client) => {
      const { rows: [row] } = await client.query<{ id: string; phone_e164: string; code_hash: string; expires_at: Date; attempts: number; verified_at: Date | null }>(`
        SELECT id, phone_e164, code_hash, expires_at, attempts, verified_at
        FROM phone_verifications WHERE (organization_id, user_id, id) = ($1, $2, $3) FOR UPDATE`,
      [organizationId, userId, input.verificationId]);
      if (!row || row.verified_at || row.expires_at <= now || row.attempts >= 5) return { status: "expired" as const };
      const expected = Buffer.from(row.code_hash, "hex");
      if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) {
        await client.query("UPDATE phone_verifications SET attempts = attempts + 1 WHERE (organization_id, id) = ($1, $2)", [organizationId, row.id]);
        return { status: "invalid" as const };
      }
      await client.query("UPDATE phone_verifications SET verified_at = $3 WHERE (organization_id, id) = ($1, $2)", [organizationId, row.id, now]);
      const contacts: { id: string; channel: string }[] = [];
      for (const channel of input.channels) {
        const { rows: [contact] } = await client.query<{ id: string }>(`INSERT INTO contact_methods
          (organization_id, user_id, channel, destination, priority, enabled, verified_at)
          VALUES ($1, $2, $3, $4, $5, true, $6)
          ON CONFLICT (organization_id, user_id, channel, destination)
          DO UPDATE SET enabled = true, priority = excluded.priority, verified_at = excluded.verified_at
          RETURNING id`, [organizationId, userId, channel, row.phone_e164, input.priority, now]);
        if (contact) contacts.push({ id: contact.id, channel });
      }
      return { status: "ok" as const, phone: row.phone_e164, contacts };
    });

    if (outcome.status === "expired") return reply.code(400).send({ error: "Verification code expired or exceeded attempts. Request a new code." });
    if (outcome.status === "invalid") return reply.code(400).send({ error: "Invalid verification code" });
    return reply.code(200).send({ verified: true, contacts: outcome.contacts });
  });
}

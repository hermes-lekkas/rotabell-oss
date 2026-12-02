// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { hashPassword } from "../../src/api/password.js";
import { installEngine } from "../../src/api/runtime.js";
import { buildApp } from "../../src/app.js";
import { signTwilioRequest } from "../../src/channels/twilio.js";
import type { DeliveryChannel } from "../../src/engine/delivery.js";
import { ingestEvent, readIncident } from "../../src/engine/incidents.js";
import { grantTopupCredits } from "../../src/hosting/credits.js";
import { incidentFixture } from "../support/fixture.js";

const twilio = {
  accountSid: "AC00000000000000000000000000000001",
  authToken: "twilio-integration-secret",
  fromNumber: "+15005550006",
  publicOrigin: "https://rotabell.example",
};

test("Pro phone verification, Twilio SMS/Voice keypad ack & escalate, credit warnings, and fallback work end-to-end", async (context) => {
  const fixture = await incidentFixture(context, { delays: [60, 60] });
  const { pool, clock, organizationId, serviceId, userIds } = fixture;
  assert.ok(userIds[0] && userIds[1]);
  const [ownerId, backupId] = userIds;

  const password = randomBytes(24).toString("base64url");
  await pool.query("UPDATE users SET role = 'admin', password_hash = $3 WHERE (organization_id, id) = ($1, $2)",
    [organizationId, ownerId, await hashPassword(password)]);

  const sentOtp: { phone: string; code: string }[] = [];
  const twilioCalls: { url: string; body: URLSearchParams }[] = [];
  const fallbackPages: string[] = [];
  const warnings: number[] = [];

  const fallback: DeliveryChannel = {
    send: async (message) => { fallbackPages.push(message.incidentId); return { status: "sent" }; },
  };
  const tickToken = randomBytes(24).toString("base64url");
  const app = buildApp(() => pool.query("SELECT 1"));
  installEngine(app, {
    pool, clock, hosted: true, tickToken, twilio,
    channels: new Map([["fallback", fallback]]),
    twilioTransport: async (input, init) => {
      twilioCalls.push({ url: String(input), body: new URLSearchParams(String(init?.body)) });
      return Response.json({ sid: `TW${twilioCalls.length}` }, { status: 201 });
    },
    sendPhoneOtp: async (phone, code) => { sentOtp.push({ phone, code }); return true; },
    phoneAlerts: {
      dailyLimit: 500,
      onOrgWarning: async (_orgId, threshold) => { warnings.push(threshold); },
    },
  });
  context.after(() => app.close());

  const login = await app.inject({ method: "POST", url: "/api/v1/session", payload: { email: "person0@example.test", password } });
  const cookie = login.cookies[0];
  assert.ok(cookie);
  const authHeaders = { cookie: `${cookie.name}=${cookie.value}`, "x-rotabell-csrf": login.json().session.csrf };

  const runTick = () => app.inject({ method: "POST", url: "/internal/tick", headers: { authorization: `Bearer ${tickToken}` } });

  // 1. Free plan cannot verify phone numbers or send SMS/Voice
  const freeVerify = await app.inject({
    method: "POST",
    url: `/api/v1/admin/organizations/${organizationId}/users/${ownerId}/phone/verify/start`,
    headers: authHeaders,
    payload: { phone: "+306912345678", countryCode: "GR" },
  });
  assert.equal(freeVerify.statusCode, 403);

  // 2. Upgrade to Pro -> phone verification succeeds and enables sms + voice
  await pool.query("UPDATE organizations SET plan = 'pro' WHERE id = $1", [organizationId]);
  const start = await app.inject({
    method: "POST",
    url: `/api/v1/admin/organizations/${organizationId}/users/${ownerId}/phone/verify/start`,
    headers: authHeaders,
    payload: { phone: "+306912345678", countryCode: "GR" },
  });
  assert.equal(start.statusCode, 202);
  assert.equal(sentOtp.length, 1);

  const confirm = await app.inject({
    method: "POST",
    url: `/api/v1/admin/organizations/${organizationId}/users/${ownerId}/phone/verify/confirm`,
    headers: authHeaders,
    payload: { verificationId: start.json().verificationId, code: sentOtp[0]!.code, channels: ["sms", "voice"], priority: 0 },
  });
  assert.equal(confirm.statusCode, 200);
  await pool.query("UPDATE contact_methods SET priority = 1 WHERE organization_id = $1 AND user_id = $2 AND channel = 'voice'", [organizationId, ownerId]);
  await fixture.addContact(ownerId, "fallback", 10);
  await fixture.addContact(backupId, "fallback", 0);

  // 3. Trigger incident -> SMS sent -> Inbound SMS reply acknowledges incident
  const inc1 = await ingestEvent(pool, clock, organizationId, serviceId, {
    eventId: "e1", dedupKey: "k1", title: "DB down", kind: "triggered", occurredAt: clock.now(),
  });
  assert.ok(inc1?.incidentId);
  await runTick();
  assert.equal(twilioCalls.length, 1);
  assert.match(twilioCalls[0]!.url, /Messages\.json$/);
  const codeMatch = /ACK (\d{4})/.exec(twilioCalls[0]!.body.get("Body") ?? "");
  assert.ok(codeMatch?.[1]);

  const smsParams = { From: "+306912345678", Body: `ACK ${codeMatch[1]}` };
  const smsUrl = `${twilio.publicOrigin}/api/v1/twilio/sms/inbound`;
  const badSms = await app.inject({
    method: "POST", url: "/api/v1/twilio/sms/inbound",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": "invalid" },
    payload: new URLSearchParams(smsParams).toString(),
  });
  assert.equal(badSms.statusCode, 403);

  const okSms = await app.inject({
    method: "POST", url: "/api/v1/twilio/sms/inbound",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": signTwilioRequest(twilio.authToken, smsUrl, smsParams) },
    payload: new URLSearchParams(smsParams).toString(),
  });
  assert.equal(okSms.statusCode, 200);
  assert.equal((await readIncident(pool, organizationId, inc1.incidentId))?.state, "acknowledged");

  // 4. Prioritize voice -> trigger incident -> TwiML + Gather press 2 escalates immediately
  await pool.query("UPDATE contact_methods SET enabled = false WHERE organization_id = $1 AND user_id = $2 AND channel = 'sms'", [organizationId, ownerId]);
  const inc2 = await ingestEvent(pool, clock, organizationId, serviceId, {
    eventId: "e2", dedupKey: "k2", title: "Queue stuck", kind: "triggered", occurredAt: clock.now(),
  });
  assert.ok(inc2?.incidentId);
  await runTick();
  assert.equal(twilioCalls.length, 2);
  assert.match(twilioCalls[1]!.url, /Calls\.json$/);
  const twimlUrl = new URL(twilioCalls[1]!.body.get("Url")!);
  const token = twimlUrl.pathname.split("/").at(-1)!;

  const twimlRes = await app.inject({
    method: "POST", url: twimlUrl.pathname,
    headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": signTwilioRequest(twilio.authToken, twimlUrl.href, {}) },
    payload: "",
  });
  assert.equal(twimlRes.statusCode, 200);
  assert.match(twimlRes.body, /Press 1 to acknowledge\. Press 2 to escalate\./);

  const gatherPath = `/api/v1/twilio/voice/gather/${token}`;
  const gatherParams = { Digits: "2" };
  const gatherRes = await app.inject({
    method: "POST", url: gatherPath,
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-twilio-signature": signTwilioRequest(twilio.authToken, `${twilio.publicOrigin}${gatherPath}`, gatherParams),
    },
    payload: new URLSearchParams(gatherParams).toString(),
  });
  assert.equal(gatherRes.statusCode, 200);
  await runTick();
  assert.ok(fallbackPages.includes(inc2.incidentId));

  // 5. Exhaust credits -> warnings at 50%, 80%, 100% + fallback continues at 0 credits
  await pool.query(`INSERT INTO phone_usage_ledger
    (organization_id, channel, country_code, credits_used, estimated_cost_micro_eur, created_at)
    VALUES ($1, 'sms', 'GR', 493, 9860000, $2)`, [organizationId, clock.now()]);
  const inc3 = await ingestEvent(pool, clock, organizationId, serviceId, {
    eventId: "e3", dedupKey: "k3", title: "Disk full", kind: "triggered", occurredAt: clock.now(),
  });
  assert.ok(inc3?.incidentId);
  await runTick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(warnings.sort((a, b) => a - b), [50, 80, 100]);
  assert.ok(fallbackPages.includes(inc3.incidentId));

  // 6. Cost report & idempotent top-up grant
  const report = await app.inject({ url: `/api/v1/admin/organizations/${organizationId}/phone/credits`, headers: authHeaders });
  assert.equal(report.statusCode, 200);
  assert.equal(report.json().remaining, 0);
  assert.equal(report.json().smsCount, 2);
  assert.equal(report.json().voiceCount, 1);
  assert.ok(report.json().estimatedCostEur > 0);

  assert.equal(await grantTopupCredits(pool, organizationId, "ord_1", 500, clock.now()), true);
  assert.equal(await grantTopupCredits(pool, organizationId, "ord_1", 500, clock.now()), false);
  const afterTopup = await app.inject({ url: `/api/v1/admin/organizations/${organizationId}/phone/credits`, headers: authHeaders });
  assert.equal(afterTopup.json().remaining, 500);
});

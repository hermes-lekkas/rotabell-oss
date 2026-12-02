// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import {
  escapeXml,
  signTwilioRequest,
  twilioSmsChannel,
  twilioVoiceChannel,
  twimlGatherPrompt,
  verifyTwilioSignature,
} from "../../src/channels/twilio.js";
import type { DeliveryMessage } from "../../src/engine/delivery.js";

const alert: DeliveryMessage = {
  organizationId: randomUUID(), incidentId: randomUUID(), notificationId: randomUUID(), userId: randomUUID(),
  generation: 1, destination: "+306912345678", idempotencyKey: "fixture", signal: AbortSignal.timeout(1_000),
  title: "API <down> & failing", serviceName: "Payments",
};

const credentials = {
  accountSid: "AC00000000000000000000000000000001",
  authToken: "test-auth-token-secret",
  fromNumber: "+15005550006",
  publicOrigin: "https://rotabell.example",
};

test("Twilio signature verification validates sorted form parameters and rejects tampering", () => {
  const url = "https://rotabell.example/api/v1/twilio/sms/inbound";
  const params = { From: "+306912345678", Body: "ACK 4821", MessageSid: "SM123" };
  const sig = signTwilioRequest(credentials.authToken, url, params);
  assert.equal(verifyTwilioSignature(credentials.authToken, url, params, sig), true);
  assert.equal(verifyTwilioSignature(credentials.authToken, url, { ...params, Body: "TAMPERED" }, sig), false);
  assert.equal(verifyTwilioSignature(credentials.authToken, url, params, "bad-signature"), false);
});

test("Twilio SMS channel sends formatted alert, supports ack code, and handles outages", async () => {
  const calls: { url: string; body: URLSearchParams; auth: string }[] = [];
  const okTransport: typeof fetch = async (input, init) => {
    assert.equal(init?.method, "POST");
    assert.equal(init?.redirect, "error");
    const headers = new Headers(init?.headers);
    calls.push({ url: String(input), body: new URLSearchParams(String(init?.body)), auth: headers.get("authorization") ?? "" });
    return Response.json({ sid: "SM999" }, { status: 201 });
  };

  const sms = twilioSmsChannel(credentials, {
    transport: okTransport,
    prepareAction: async () => ({ token: "tok1", shortCode: "4821" }),
  });
  const sent = await sms.send(alert);
  assert.deepEqual(sent, { status: "sent", receiptId: "SM999" });
  assert.equal(calls.length, 1);
  assert.match(calls[0]!.url, /\/Accounts\/AC00000000000000000000000000000001\/Messages\.json$/);
  assert.equal(calls[0]!.body.get("To"), "+306912345678");
  assert.equal(calls[0]!.body.get("From"), "+15005550006");
  assert.match(calls[0]!.body.get("Body") ?? "", /Payments: API <down> & failing.*Reply ACK 4821/);
  assert.ok(calls[0]!.auth.startsWith("Basic "));

  const outage = twilioSmsChannel(credentials, {
    transport: async () => new Response("rate limited", { status: 429, headers: { "retry-after": "5" } }),
  });
  assert.deepEqual(await outage.send(alert), { status: "retryable", errorCode: "provider_429", retryAfterSeconds: 5 });

  assert.equal((await sms.send({ ...alert, destination: "+8613800138000" })).status, "permanent");
});

test("Twilio Voice channel initiates call with TwiML callback and escapes XML safely", async () => {
  const calls: { url: string; body: URLSearchParams }[] = [];
  const okTransport: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), body: new URLSearchParams(String(init?.body)) });
    return Response.json({ sid: "CA777" }, { status: 201 });
  };

  const voice = twilioVoiceChannel(credentials, {
    transport: okTransport,
    prepareAction: async () => ({ token: "voice-tok-1", shortCode: "1234" }),
  });
  assert.deepEqual(await voice.send(alert), { status: "sent", receiptId: "CA777" });
  assert.match(calls[0]!.url, /\/Calls\.json$/);
  assert.equal(calls[0]!.body.get("Url"), "https://rotabell.example/api/v1/twilio/voice/twiml/voice-tok-1");

  const twiml = twimlGatherPrompt("Payments", "API <down> & failing", "https://rotabell.example/api/v1/twilio/voice/gather/voice-tok-1");
  assert.match(twiml, /API &lt;down&gt; &amp; failing/);
  assert.match(twiml, /Press 1 to acknowledge\. Press 2 to escalate\./);
  assert.equal(escapeXml(`"a"&'b'<c>`), "&quot;a&quot;&amp;&apos;b&apos;&lt;c&gt;");
});

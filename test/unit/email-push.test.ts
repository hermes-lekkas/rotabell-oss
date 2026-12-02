// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { createECDH, randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import type { SendMailOptions } from "nodemailer";
import { generateVAPIDKeys } from "web-push";
import { createActionLinks } from "../../src/api/notification-actions.js";
import { emailChannel } from "../../src/channels/email.js";
import { webPushChannel } from "../../src/channels/web-push.js";
import type { DeliveryMessage } from "../../src/engine/delivery.js";

const alert: DeliveryMessage = {
  organizationId: randomUUID(), incidentId: randomUUID(), notificationId: randomUUID(), userId: randomUUID(),
  generation: 1, destination: "person@example.test", idempotencyKey: "fixture", signal: AbortSignal.timeout(1_000),
  title: "Website unreachable", serviceName: "Website",
};
const actions = createActionLinks("https://rotabell.example", randomBytes(32).toString("base64url"), { now: () => new Date() });

test("SMTP includes signed links, requires an accepted recipient, and retries a temporary provider outage", async () => {
  const requests: SendMailOptions[] = [];
  const channel = emailChannel("rotabell@example.test", async (message) => {
    requests.push(message);
    return { accepted: [message.to], messageId: "smtp-fixture-receipt" };
  }, actions);
  assert.deepEqual(await channel.send(alert), { status: "sent", receiptId: "smtp-fixture-receipt" });
  assert.equal(requests[0]?.to, alert.destination);
  assert.match(String(requests[0]?.text), /Acknowledge: https:\/\/rotabell.example\/notification-action/);
  assert.match(String(requests[0]?.text), /Resolve: https:\/\/rotabell.example\/notification-action/);
  assert.equal((await channel.send({ ...alert, destination: "person@example.test, other@example.test" })).status, "permanent");
  assert.equal(requests.length, 1);
  const outage = emailChannel("rotabell@example.test", async () => { throw Object.assign(new Error("unavailable"), { responseCode: 421 }); });
  assert.deepEqual(await outage.send(alert), { status: "retryable", errorCode: "smtp_421" });
});

test("VAPID sends an encrypted notification, handles an outage, and rejects non-push hosts", async () => {
  const keys = createECDH("prime256v1");
  keys.generateKeys();
  const destination = JSON.stringify({ endpoint: "https://fcm.googleapis.com/fcm/send/fixture", keys: {
    auth: randomBytes(16).toString("base64url"), p256dh: keys.getPublicKey().toString("base64url"),
  } });
  const vapid = { subject: "mailto:rotabell@example.test", ...generateVAPIDKeys() };
  let requests = 0;
  const transport: typeof fetch = async (input, config) => {
    requests++;
    assert.equal(String(input), "https://fcm.googleapis.com/fcm/send/fixture");
    assert.equal(config?.redirect, "error");
    assert.equal(config?.signal, alert.signal);
    const headers = new Headers(config?.headers);
    assert.match(headers.get("authorization") ?? "", /^vapid /);
    assert.equal(headers.get("content-encoding"), "aes128gcm");
    assert.ok(config?.body instanceof Uint8Array && config.body.byteLength > 16);
    return new Response(null, { status: requests === 1 ? 201 : 503 });
  };
  const channel = webPushChannel(vapid, actions, transport);
  assert.deepEqual(await channel.send({ ...alert, destination }), { status: "sent" });
  assert.equal((await channel.send({ ...alert, destination })).status, "retryable");
  assert.equal((await channel.send({ ...alert, destination: destination.replace("fcm.googleapis.com", "127.0.0.1") })).status, "permanent");
  assert.equal(requests, 2);
});

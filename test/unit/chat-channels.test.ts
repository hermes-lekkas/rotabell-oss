// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { createActionLinks } from "../../src/api/notification-actions.js";
import { discordChannel } from "../../src/channels/discord.js";
import { slackChannel } from "../../src/channels/slack.js";
import { telegramChannel } from "../../src/channels/telegram.js";
import type { DeliveryMessage } from "../../src/engine/delivery.js";

const clock = { now: () => new Date("2026-12-01T10:00:00Z") };
const actions = createActionLinks("https://rotabell.example", randomBytes(32).toString("base64url"), clock);
const alert: DeliveryMessage = {
  organizationId: randomUUID(), incidentId: randomUUID(), notificationId: randomUUID(), userId: randomUUID(),
  generation: 1, destination: "", idempotencyKey: "fixture", signal: AbortSignal.timeout(1_000), title: "Website unreachable", serviceName: "Website",
};

function capture(first: Response) {
  const requests: { url: URL; body: Record<string, unknown> }[] = [];
  const transport: typeof fetch = async (input, init) => {
    assert.equal(init?.redirect, "error");
    assert.equal(init?.method, "POST");
    assert.equal(init?.signal, alert.signal);
    requests.push({ url: new URL(String(input)), body: JSON.parse(String(init?.body)) });
    return first;
  };
  return { transport, requests };
}

test("Telegram sends a chat message with signed buttons and parses its receipt and outage retry", async () => {
  const token = `12345:${randomBytes(32).toString("base64url")}`;
  const ok = capture(Response.json({ ok: true, result: { message_id: 47 } }));
  const destination = "-100123";
  assert.deepEqual(await telegramChannel(token, actions, ok.transport).send({ ...alert, destination }), { status: "sent", receiptId: "47" });
  assert.equal(ok.requests[0]?.url.hostname, "api.telegram.org");
  assert.equal(ok.requests[0]?.body.chat_id, destination);
  assert.match(JSON.stringify(ok.requests[0]?.body.reply_markup), /Acknowledge.*notification-action.*Resolve/);
  const outage = capture(Response.json({ ok: false, error_code: 429, parameters: { retry_after: 12 } }, { status: 429 }));
  assert.deepEqual(await telegramChannel(token, actions, outage.transport).send({ ...alert, destination }),
    { status: "retryable", errorCode: "provider_429", retryAfterSeconds: 12 });
});

test("Slack sends a Block Kit message and handles an outage or an invalid destination", async () => {
  const ok = capture(new Response("ok"));
  const destination = "https://hooks.slack.com/services/TEAM/CHANNEL/fixture";
  assert.deepEqual(await slackChannel(actions, ok.transport).send({ ...alert, destination }), { status: "sent" });
  assert.match(JSON.stringify(ok.requests[0]?.body.blocks), /plain_text.*Acknowledge.*Resolve/);
  const outage = capture(new Response(null, { status: 503 }));
  assert.equal((await slackChannel(actions, outage.transport).send({ ...alert, destination })).status, "retryable");
  assert.equal((await slackChannel(actions, outage.transport).send({ ...alert, destination: "https://hooks.slack.com.example.test/services/A/B/C" })).status, "permanent");
  assert.equal(outage.requests.length, 1);
});

test("Discord requests confirmation, disables mentions, and handles an outage", async () => {
  const ok = capture(Response.json({ id: "10" }));
  const destination = "https://discord.com/api/webhooks/100200300/token?thread_id=340";
  assert.deepEqual(await discordChannel(actions, ok.transport).send({ ...alert, destination, title: "[Check](https://example.test) @here" }), { status: "sent" });
  assert.equal(ok.requests[0]?.url.searchParams.get("wait"), "true");
  assert.equal(ok.requests[0]?.url.searchParams.get("thread_id"), "340");
  assert.equal(ok.requests[0]?.url.searchParams.get("with_components"), "true");
  assert.deepEqual(ok.requests[0]?.body.allowed_mentions, { parse: [] });
  assert.equal(ok.requests[0]?.body.content, "Website: \\[Check\\](https://example.test) @here");
  assert.equal(ok.requests[0]?.body.flags, 4);
  const outage = capture(new Response(null, { status: 503 }));
  assert.equal((await discordChannel(actions, outage.transport).send({ ...alert, destination })).status, "retryable");
});

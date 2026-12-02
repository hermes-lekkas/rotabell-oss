// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { createActionLinks } from "../../src/api/notification-actions.js";
import { installEngine } from "../../src/api/runtime.js";
import { buildApp } from "../../src/app.js";
import type { DeliveryChannel } from "../../src/engine/delivery.js";
import { ingestEvent, readIncident } from "../../src/engine/incidents.js";
import { tick } from "../../src/engine/worker.js";
import { incidentFixture } from "../support/fixture.js";

test("a notification link requires a valid POST and stops later escalation", async (context) => {
  const fixture = await incidentFixture(context, { delays: [30, 30] });
  const { pool, clock, organizationId, serviceId, userIds } = fixture;
  assert.ok(userIds[0] && userIds[1]);
  await fixture.addContact(userIds[0], "record");
  await fixture.addContact(userIds[1], "record");
  const adminToken = randomBytes(32).toString("base64url");
  const actions = createActionLinks("https://rotabell.example", randomBytes(32).toString("base64url"), clock, 120_000);
  const pages: ReturnType<typeof actions.links>[] = [];
  const record: DeliveryChannel = { send: async (message) => { pages.push(actions.links(message)); return { status: "sent" }; } };
  const channels = new Map([["record", record]]);
  const app = buildApp(() => pool.query("SELECT 1"));
  installEngine(app, { pool, clock, actions, adminToken });
  context.after(() => app.close());

  const result = await ingestEvent(pool, clock, organizationId, serviceId, {
    eventId: "fire", dedupKey: "website", title: "Website unreachable", kind: "triggered", occurredAt: clock.now(),
  });
  assert.ok(result?.incidentId);
  await tick(pool, clock, channels);
  const page = pages[0];
  assert.ok(page);
  const redirect = new URL(page.acknowledge);
  const acknowledge = redirect.pathname + redirect.search;
  const read = () => readIncident(pool, organizationId, result.incidentId!);

  const get = await app.inject(acknowledge);
  assert.equal(get.statusCode, 200);
  assert.equal(get.headers["referrer-policy"], "no-referrer");
  assert.match(get.body, /<form method="post">/);
  assert.equal((await read())?.state, "triggered");
  const token = redirect.searchParams.get("token")!;
  const changed = (token.startsWith("A") ? "B" : "A") + token.slice(1);
  assert.equal((await app.inject({ method: "POST", url: `${redirect.pathname}?token=${changed}` })).statusCode, 403);
  assert.equal((await app.inject({ method: "POST", url: acknowledge, headers: { "content-type": "application/x-www-form-urlencoded" }, payload: "confirm=1" })).statusCode, 200);
  assert.equal((await read())?.state, "acknowledged");

  clock.advance(90);
  await tick(pool, clock, channels);
  assert.equal(pages.length, 1);
  const log = await app.inject({ url: `/api/v1/admin/organizations/${organizationId}/incidents/${result.incidentId}/notifications`,
    headers: { authorization: `Bearer ${adminToken}` } });
  assert.equal(log.statusCode, 200);
  assert.equal(log.json().notifications[0].attempts[0].outcome, "sent");
  const resolve = new URL(page.resolve);
  assert.equal((await app.inject({ method: "POST", url: resolve.pathname + resolve.search })).statusCode, 200);
  assert.equal((await read())?.state, "resolved");

  clock.advance(30);
  assert.equal((await app.inject(acknowledge)).statusCode, 403);
  assert.equal((await read())?.timeline.filter(({ kind }) => kind === "acknowledged").length, 1);
});

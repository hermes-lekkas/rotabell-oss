// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { ingestEvent, readIncident } from "../../src/engine/incidents.js";
import { incidentFixture } from "../support/fixture.js";

test("open alerts deduplicate by service, remember event IDs, and resolve automatically", async (context) => {
  const { pool, clock, organizationId, serviceId, createService } = await incidentFixture(context);
  const event = { eventId: "first", dedupKey: "unreachable", title: "Website unreachable", kind: "triggered" as const, occurredAt: clock.now() };
  const first = await ingestEvent(pool, clock, organizationId, serviceId, event);
  assert.ok(first?.incidentId);
  assert.deepEqual(await ingestEvent(pool, clock, organizationId, serviceId, event), { disposition: "duplicate", incidentId: first.incidentId });
  const attached = await ingestEvent(pool, clock, organizationId, serviceId, { ...event, eventId: "second" });
  assert.equal(attached?.incidentId, first.incidentId);
  const another = await ingestEvent(pool, clock, organizationId, await createService("API"), event);
  assert.ok(another?.incidentId);
  assert.notEqual(another.incidentId, first.incidentId);

  const resolution = { ...event, eventId: "resolved", kind: "resolved" as const };
  await ingestEvent(pool, clock, organizationId, serviceId, resolution);
  assert.equal((await readIncident(pool, organizationId, another.incidentId))?.state, "triggered");
  const incident = await readIncident(pool, organizationId, first.incidentId);
  assert.equal(incident?.state, "resolved");
  assert.deepEqual(incident.timeline.map((event) => event.kind), ["triggered", "alert_attached", "resolved"]);
  assert.deepEqual(await ingestEvent(pool, clock, organizationId, serviceId, resolution), { disposition: "duplicate", incidentId: first.incidentId });
});

test("late firing and resolution webhooks preserve the newest incident state", async (context) => {
  const { pool, clock, organizationId, serviceId } = await incidentFixture(context);
  const send = (eventId: string, seconds: number, kind: "triggered" | "resolved") => ingestEvent(pool, clock, organizationId, serviceId, {
    eventId, dedupKey: "website", title: "Website unreachable", kind,
    occurredAt: new Date(clock.now().getTime() + seconds * 1_000),
  });

  assert.deepEqual(await send("stop-first", 15, "resolved"), { disposition: "ignored", incidentId: null });
  assert.deepEqual(await send("late-start", 0, "triggered"), { disposition: "ignored", incidentId: null });
  assert.deepEqual(await send("same-instant-start", 15, "triggered"), { disposition: "ignored", incidentId: null });
  const newer = await send("new-start", 20, "triggered");
  assert.ok(newer?.incidentId);
  assert.deepEqual(await send("old-stop", 18, "resolved"), { disposition: "ignored", incidentId: null });
  assert.equal((await readIncident(pool, organizationId, newer.incidentId))?.state, "triggered");
  assert.equal((await pool.query("SELECT id FROM alerts")).rowCount, 5);
});

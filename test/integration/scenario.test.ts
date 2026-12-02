// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { installEngine } from "../../src/api/runtime.js";
import { buildApp } from "../../src/app.js";
import type { DeliveryChannel } from "../../src/engine/delivery.js";
import { freshDatabase, TestClock } from "../support/database.js";

test("HTTP scenario pages three responders and then acknowledges the incident", async (context) => {
  const pool = await freshDatabase(context);
  const clock = new TestClock();
  const adminToken = randomBytes(32).toString("base64url");
  const tickToken = randomBytes(32).toString("base64url");
  const pages: string[] = [];
  const record: DeliveryChannel = { send: async ({ destination }) => {
    pages.push(destination);
    return { status: "sent" };
  } };
  const app = buildApp(() => pool.query("SELECT 1"));
  installEngine(app, { pool, clock, adminToken, tickToken, channels: new Map([["record", record]]) });
  context.after(() => app.close());
  const base = await app.listen({ host: "127.0.0.1", port: 0 });
  const prefix = "/api/v1/admin/organizations";

  async function post(path: string, token: string, body?: unknown) {
    const response = await fetch(base + path, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json: unknown = await response.json();
    assert.ok(response.ok, `${path} returned ${response.status}: ${JSON.stringify(json)}`);
    return json;
  }
  async function create(path: string, input: unknown): Promise<string> {
    const created = await post(path, adminToken, input) as { id: string };
    assert.ok(created.id);
    return created.id;
  }

  const unauthorized = await fetch(base + prefix, { method: "POST" });
  assert.equal(unauthorized.status, 401);
  await unauthorized.body?.cancel();
  const wrongRole = await fetch(base + "/internal/tick", { method: "POST", headers: { authorization: `Bearer ${adminToken}` } });
  assert.equal(wrongRole.status, 401);
  await wrongRole.body?.cancel();

  const organization = prefix + "/" + await create(prefix, { name: "Scenario org" });
  const teamId = await create(organization + "/teams", { name: "Operations" });
  const users: string[] = [];
  for (const displayName of ["Alex", "Blair", "Casey", "Drew"]) {
    const id = await create(organization + "/users", { teamId, displayName, email: `${displayName.toLowerCase()}@example.test` });
    users.push(id);
    await create(`${organization}/users/${id}/contacts`, { channel: "record", destination: displayName });
  }
  const team = `${organization}/teams/${teamId}`;
  const scheduleId = await create(team + "/schedules", { name: "Primary rota", timezone: "UTC", layers: [
    { startDate: "2026-11-30", handoffTime: "10:00", shiftDays: 1, users: [users[0], users[3]] },
  ] });
  const schedule = `${organization}/schedules/${scheduleId}`;
  await create(schedule + "/overrides", {
    userId: users[0], start: clock.now(), end: new Date(clock.now().getTime() + 10_000),
  });
  const onCall = await fetch(base + schedule + "/on-call", { headers: { authorization: `Bearer ${adminToken}` } });
  assert.equal(onCall.status, 200);
  assert.deepEqual(await onCall.json(), { userIds: [users[0]] });

  const policyId = await create(team + "/policies", { name: "Three responders", steps: [
    { delaySeconds: 30, targets: [{ scheduleId }, { userId: users[0] }] },
    { delaySeconds: 60, targets: [{ userId: users[1] }] },
    { delaySeconds: 60, targets: [{ userId: users[2] }] },
  ], fallback: [{ userId: users[3] }] });
  const serviceId = await create(team + "/services", { name: "Website", policyId });
  const dashboardPath = organization + "/dashboard";
  const headers = { authorization: `Bearer ${adminToken}` };
  const dashboard = await (await fetch(base + dashboardPath, { headers })).json() as {
    schedules: { userIds: string[] }[]; policies: { id: string; steps: unknown[] }[]; services: { id: string }[];
  };
  assert.deepEqual(dashboard.schedules[0]?.userIds, [users[0]]);
  assert.equal(dashboard.policies[0]?.steps.length, 3);
  assert.equal(dashboard.services[0]?.id, serviceId);
  const fire = await post(`${organization}/services/${serviceId}/events`, adminToken, {
    eventId: "scenario", dedupKey: "website", title: "Website unreachable", kind: "triggered", occurredAt: clock.now(),
  }) as { incidentId: string };
  assert.ok(fire.incidentId);

  const updated = await fetch(base + `${team}/policies/${policyId}`, { method: "PUT", headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ name: "Updated policy", steps: [{ delaySeconds: 30, targets: [{ userId: users[3] }] }], fallback: [{ userId: users[3] }] }) });
  assert.equal(updated.status, 200);

  for (const [seconds, name] of [[0, "Alex"], [30, "Blair"], [60, "Casey"]] as const) {
    clock.advance(seconds);
    await post("/internal/tick", tickToken);
    assert.equal(pages.at(-1), name);
    console.log(`Paged ${name} at ${clock.now().toISOString()}`);
  }
  const incident = `${organization}/incidents/${fire.incidentId}`;
  await post(incident + "/acknowledge", adminToken);
  clock.advance(600);
  await post("/internal/tick", tickToken);
  assert.deepEqual(pages, ["Alex", "Blair", "Casey"]);
  const response = await fetch(base + incident, { headers: { authorization: `Bearer ${adminToken}` } });
  assert.equal(response.status, 200);
  const detail = await response.json() as { state: string; timeline: { kind: string }[] };
  assert.equal(detail.state, "acknowledged");
  assert.equal(detail.timeline.filter(({ kind }) => kind === "notification_sent").length, 3);
  console.log("Incident acknowledged, and no further page was sent");
});

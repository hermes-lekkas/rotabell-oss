// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { makeIntegration } from "../../src/api/ingress.js";
import { createActionLinks } from "../../src/api/notification-actions.js";
import { hashPassword } from "../../src/api/password.js";
import { installEngine } from "../../src/api/runtime.js";
import { buildApp } from "../../src/app.js";
import type { DeliveryChannel } from "../../src/engine/delivery.js";
import { tick } from "../../src/engine/worker.js";
import { insertId } from "../support/database.js";
import { incidentFixture } from "../support/fixture.js";

test("workspace sessions, webhook keys, signed actions and deliveries keep tenants separate", async (context) => {
  const { pool, clock, organizationId, serviceId, userIds, teamId, policyId, addContact } = await incidentFixture(context);
  const user = userIds[0];
  assert.ok(user);
  const other = await insertId(pool, "INSERT INTO organizations (name) VALUES ('Second workspace') RETURNING id");
  const otherUser = await insertId(pool, `INSERT INTO users (organization_id, email, display_name)
    VALUES ($1, 'other@example.test', 'Other responder') RETURNING id`, [other]);
  await pool.query("INSERT INTO teams (organization_id, id, name) VALUES ($1, $2, 'Other team')", [other, teamId]);
  await pool.query(`INSERT INTO escalation_policies (organization_id, team_id, id, name)
    VALUES ($1, $2, $3, 'Other policy')`, [other, teamId, policyId]);
  await pool.query("INSERT INTO policy_steps VALUES ($1, $2, 0, 0)", [other, policyId]);
  await pool.query(`INSERT INTO policy_targets (organization_id, policy_id, step_position, user_id)
    VALUES ($1, $2, 0, $3)`, [other, policyId, otherUser]);
  await pool.query(`INSERT INTO services (organization_id, team_id, id, policy_id, name)
    VALUES ($1, $2, $3, $4, 'Other service')`, [other, teamId, serviceId, policyId]);
  await addContact(user, "test");
  await pool.query(`INSERT INTO contact_methods (organization_id, user_id, channel, destination)
    VALUES ($1, $2, 'test', 'other-destination')`, [other, otherUser]);

  const password = randomBytes(24).toString("base64url");
  await pool.query(`UPDATE users SET role = 'admin', password_hash = $3 WHERE (organization_id, id) = ($1, $2)`,
    [organizationId, user, await hashPassword(password)]);
  const actions = createActionLinks("https://rotabell.example", randomBytes(32).toString("base64url"), clock);
  const pages: Parameters<DeliveryChannel["send"]>[0][] = [];
  const channel: DeliveryChannel = { replaySafe: true, async send(page) { pages.push(page); return { status: "sent" }; } };
  const app = buildApp(() => pool.query("SELECT 1"));
  installEngine(app, { pool, clock, channels: new Map([["test", channel]]), actions });
  context.after(() => app.close());

  const login = await app.inject({ method: "POST", url: "/api/v1/session", payload: { email: "person0@example.test", password, organizationId } });
  assert.equal(login.statusCode, 200);
  const headers = { cookie: login.cookies[0]?.name + "=" + login.cookies[0]?.value, "x-rotabell-csrf": login.json().session.csrf };
  const admin = `/api/v1/admin/organizations/${organizationId}`;
  const outside = `/api/v1/admin/organizations/${other}`;
  const dashboard = await app.inject({ url: `${admin}/dashboard`, headers });
  assert.equal(dashboard.statusCode, 200);
  assert.equal(dashboard.json().services[0].name, "Website");
  assert.equal((await app.inject({ url: `${outside}/dashboard`, headers })).statusCode, 403);
  assert.equal((await app.inject({ method: "POST", url: `${outside}/teams`, headers, payload: { name: "Blocked" } })).statusCode, 403);
  assert.equal((await app.inject({ method: "POST", url: `${admin}/users/${otherUser}/contacts`, headers,
    payload: { channel: "test", destination: "blocked" } })).statusCode, 400);
  assert.equal((await app.inject({ method: "POST", url: `${admin}/teams/${teamId}/policies`, headers,
    payload: { name: "Blocked", steps: [{ targets: [{ userId: otherUser }], delaySeconds: 30 }], fallback: [] } })).statusCode, 400);

  const ownKey = await makeIntegration(pool, organizationId, serviceId, "First", "generic");
  const otherKey = await makeIntegration(pool, other, serviceId, "Second", "generic");
  const payload = { eventId: "same-event", dedupKey: "same-stream", kind: "triggered", title: "Tenant alert", occurredAt: clock.now().toISOString() };
  const fire = (url: string) => app.inject({ method: "POST", url, payload });
  const first = await fire(ownKey.path);
  const second = await fire(otherKey.path);
  assert.equal(first.statusCode, 202);
  assert.equal(second.statusCode, 202);
  const ownIncident = first.json().events[0].incidentId;
  const otherIncident = second.json().events[0].incidentId;
  assert.notEqual(ownIncident, otherIncident);
  assert.equal((await app.inject({ url: `${admin}/incidents/${otherIncident}`, headers })).statusCode, 404);
  assert.equal((await app.inject({ url: `${outside}/incidents/${otherIncident}/notifications`, headers })).statusCode, 403);

  // An old snapshot can still contain stale IDs. They must never appear in the paging timeline or delivery lookup.
  await pool.query(`UPDATE incidents SET policy_plan = jsonb_set(policy_plan, '{steps,0,targets}', policy_plan #> '{steps,0,targets}' || $3::jsonb)
    WHERE (organization_id, id) = ($1, $2)`, [organizationId, ownIncident, JSON.stringify([{ userId: otherUser }, { scheduleId: randomUUID() }])]);
  await tick(pool, clock, new Map([["test", channel]]));
  assert.deepEqual(pages.map(({ organizationId, destination }) => [organizationId, destination]).sort(),
    [[organizationId, user], [other, "other-destination"]].sort());
  const ownPage = pages.find((page) => page.organizationId === organizationId);
  assert.ok(ownPage);
  const link = new URL(actions.links(ownPage).acknowledge);
  assert.equal((await app.inject({ method: "POST", url: link.pathname + link.search })).statusCode, 200);
  const incident = await app.inject({ url: `${admin}/incidents/${ownIncident}`, headers });
  assert.equal(incident.json().state, "acknowledged");
  assert.deepEqual(incident.json().timeline.find(({ kind }: { kind: string }) => kind === "escalation_step").details.userIds, [user]);
  const untouched = await pool.query<{ state: string }>("SELECT state FROM incidents WHERE (organization_id, id) = ($1, $2)", [other, otherIncident]);
  assert.equal(untouched.rows[0]?.state, "triggered");
});

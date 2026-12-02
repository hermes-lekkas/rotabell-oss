// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { hashPassword } from "../../src/api/password.js";
import { installEngine } from "../../src/api/runtime.js";
import { buildApp } from "../../src/app.js";
import { ingestEvent, setIncidentState } from "../../src/engine/incidents.js";
import { incidentFixture } from "../support/fixture.js";

test("hosted limits are workspace-scoped and concurrent writes stay within plan capacity", async (context) => {
  const { pool, clock, organizationId, teamId, policyId, serviceId, userIds } = await incidentFixture(context);
  const password = randomBytes(24).toString("base64url");
  await pool.query("UPDATE users SET role = 'admin', password_hash = $3 WHERE (organization_id, id) = ($1, $2)",
    [organizationId, userIds[0], await hashPassword(password)]);
  const app = buildApp(() => pool.query("SELECT 1"));
  installEngine(app, { pool, clock, hosted: true });
  context.after(() => app.close());
  const login = await app.inject({ method: "POST", url: "/api/v1/session", payload: { email: "person0@example.test", password } });
  const cookie = login.cookies[0];
  assert.ok(cookie);
  const headers = { cookie: `${cookie.name}=${cookie.value}`, "x-rotabell-csrf": login.json().session.csrf };
  const org = `/api/v1/admin/organizations/${organizationId}`;
  const post = (path: string, payload: object) => app.inject({ method: "POST", url: org + path, headers, payload });
  const user = (index: number) => post("/users", { displayName: `Extra ${index}`, email: `extra${index}@example.test` });
  const service = (index: number) => post(`/teams/${teamId}/services`, { name: `Service ${index}`, policyId });
  const codes = async (operations: Promise<{ statusCode: number }>[]) => (await Promise.all(operations)).map(({ statusCode }) => statusCode).sort();
  assert.deepEqual(await codes([user(1), user(2)]), [201, 409]);
  assert.deepEqual(await codes(Array.from({ length: 5 }, (_, i) => service(i))), [201, 201, 201, 201, 409]);

  const fire = (key: string) => ingestEvent(pool, clock, organizationId, serviceId,
    { eventId: key, dedupKey: key, kind: "triggered", title: key, occurredAt: clock.now() });
  const old = (await fire("Old resolved alert"))?.incidentId;
  const open = (await fire("Still open alert"))?.incidentId;
  assert.ok(old && open);
  await setIncidentState(pool, clock, organizationId, old, "resolved");
  clock.advance(31 * 86_400);
  await pool.query("UPDATE sessions SET expires_at = $1", [new Date(clock.now().getTime() + 60_000)]);
  const get = (path: string) => app.inject({ url: org + path, headers });
  const snapshot = await get("/dashboard");
  assert.equal(snapshot.json().plan, "free");
  assert.deepEqual(snapshot.json().incidents.map(({ id }: { id: string }) => id), [open]);
  assert.equal((await get(`/incidents/${old}`)).statusCode, 404);
  assert.equal((await get(`/incidents/${old}/notifications`)).statusCode, 404);
  assert.equal((await post(`/incidents/${old}/acknowledge`, {})).statusCode, 404);
  assert.equal((await get(`/incidents/${open}`)).statusCode, 200);

  await pool.query("UPDATE organizations SET plan = 'team' WHERE id = $1", [organizationId]);
  assert.equal((await user(3)).statusCode, 201);
  assert.equal((await service(6)).statusCode, 201);
  assert.equal((await get(`/incidents/${old}`)).statusCode, 200);
  assert.equal((await get(`/incidents/${old}/notifications`)).statusCode, 200);
  assert.equal((await get("/dashboard")).json().plan, "team");
  await pool.query("UPDATE organizations SET plan = 'free' WHERE id = $1", [organizationId]);
  assert.equal((await user(4)).statusCode, 409);
  assert.equal((await get(`/incidents/${open}`)).statusCode, 200);
  assert.equal((await get(`/incidents/${old}`)).statusCode, 404);
});

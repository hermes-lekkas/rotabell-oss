// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { installEngine } from "../../src/api/runtime.js";
import { buildApp } from "../../src/app.js";
import { makeIntegration } from "../../src/api/ingress.js";
import { incidentFixture } from "../support/fixture.js";

test("webhook keys are hashed, scoped, rate limited across app replicas, and revocable", async (context) => {
  const { pool, clock, organizationId, serviceId } = await incidentFixture(context);
  const token = randomBytes(32).toString("base64url");
  const makeApp = () => {
    const app = buildApp(() => pool.query("SELECT 1"));
    installEngine(app, { pool, clock, adminToken: token, webhookLimit: 2 });
    context.after(() => app.close());
    return app;
  };
  const first = makeApp();
  const second = makeApp();
  const headers = { authorization: `Bearer ${token}` };
  const config = `/api/v1/admin/organizations/${organizationId}/services/${serviceId}/integrations`;
  const created = await first.inject({ method: "POST", url: config, headers, payload: { name: "Home Assistant" } });
  assert.equal(created.statusCode, 201);
  assert.equal(created.headers["cache-control"], "no-store");
  const { id, key } = created.json<{ id: string; key: string }>();
  const { rows: [stored] } = await pool.query<{ key_hash: string }>("SELECT key_hash FROM integration_keys WHERE id = $1", [id]);
  assert.match(stored?.key_hash ?? "", /^[a-f0-9]{64}$/);
  assert.notEqual(stored?.key_hash, key);

  const payload = { eventId: "home-1", dedupKey: "home", kind: "triggered", title: "Home alert", occurredAt: clock.now().toISOString() };
  const url = `/api/v1/integrations/${key}/events`;
  assert.equal((await first.inject({ method: "POST", url: `/api/v1/integrations/${randomBytes(32).toString("base64url")}/events`, payload })).statusCode, 401);
  const accepted = await first.inject({ method: "POST", url, payload });
  assert.equal(accepted.statusCode, 202);
  assert.equal(accepted.json().events[0].disposition, "processed");
  const duplicate = await second.inject({ method: "POST", url, payload });
  assert.equal(duplicate.statusCode, 202);
  assert.equal(duplicate.json().events[0].disposition, "duplicate");
  const limited = await first.inject({ method: "POST", url, payload });
  assert.equal(limited.statusCode, 429);
  assert.equal(limited.headers["retry-after"], "60");
  assert.equal((await pool.query("SELECT id FROM incidents")).rowCount, 1);

  assert.equal((await first.inject({ method: "DELETE", url: `${config}/${id}`, headers })).statusCode, 204);
  assert.equal((await second.inject({ method: "POST", url, payload })).statusCode, 401);
});

test("grouped events use weighted credits and future input cannot advance a stream watermark", async (context) => {
  const { pool, clock, organizationId, serviceId } = await incidentFixture(context);
  const app = buildApp(() => pool.query("SELECT 1"));
  installEngine(app, { pool, clock, webhookLimit: 2 });
  context.after(() => app.close());
  const grouped = await makeIntegration(pool, organizationId, serviceId, "Alertmanager", "alertmanager");
  const valid = { status: "firing", labels: { alertname: "Test" }, startsAt: clock.now().toISOString() };
  const future = new Date(clock.now().getTime() + 300_001).toISOString();
  const postGroup = (alerts: unknown[]) => app.inject({ method: "POST", url: grouped.path, payload: { alerts } });
  assert.equal((await app.inject({ method: "POST", url: `/api/v1/integrations/${randomBytes(32).toString("base64url")}/events`,
    headers: { "content-type": "application/json" }, payload: "{" })).statusCode, 401);
  assert.equal((await postGroup([valid, { ...valid, startsAt: future }])).statusCode, 400);
  assert.equal((await postGroup(Array.from({ length: 21 }, (_, i) => ({ ...valid, fingerprint: String(i) })))).statusCode, 429);
  assert.equal((await pool.query("SELECT id FROM incidents")).rowCount, 0);

  await pool.query(`INSERT INTO alerts
    (organization_id, service_id, dedup_key, event_id, title, kind, occurred_at, received_at)
    VALUES ($1, $2, 'legacy', 'legacy-future', 'Archived alert', 'resolved', $3, $4)`, [organizationId, serviceId, future, clock.now()]);
  const generic = await makeIntegration(pool, organizationId, serviceId, "Generic", "generic");
  const accepted = await app.inject({ method: "POST", url: generic.path,
    payload: { eventId: "legitimate", dedupKey: "legacy", title: "Test", kind: "triggered", occurredAt: valid.startsAt } });
  assert.equal(accepted.statusCode, 202);
  assert.equal(accepted.json().events[0].disposition, "processed");
});

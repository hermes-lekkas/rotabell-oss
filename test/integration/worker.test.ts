// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { createPool } from "../../src/db/pool.js";
import { changeState, ingestEvent, lockIncident, readIncident, setIncidentState } from "../../src/engine/incidents.js";
import { tick } from "../../src/engine/worker.js";
import type { DeliveryChannel, DeliveryMessage } from "../../src/engine/delivery.js";
import { incidentFixture } from "../support/fixture.js";

type Fixture = Awaited<ReturnType<typeof incidentFixture>>;

async function trigger(fixture: Fixture) {
  const { pool, clock, organizationId, serviceId } = fixture;
  const result = await ingestEvent(pool, clock, organizationId, serviceId, {
    eventId: "fire", dedupKey: "website", title: "Website unreachable", kind: "triggered", occurredAt: clock.now(),
  });
  assert.ok(result?.incidentId);
  return result.incidentId;
}

function recorder() {
  const messages: DeliveryMessage[] = [];
  const channel: DeliveryChannel = { send: async (message) => { messages.push(message); return { status: "sent" }; } };
  return { messages, channels: new Map([["record", channel]]) };
}

test("a restarted worker and a concurrent replica honor delays, repeats, and fallback exactly once", async (context) => {
  const fixture = await incidentFixture(context, { delays: [3, 6], repeat: 1 });
  const { pool, clock, userIds } = fixture;
  for (const id of userIds) await fixture.addContact(id, "record");
  await trigger(fixture);
  const { channels, messages } = recorder();
  const url = process.env.ROTABELL_TEST_DATABASE_URL;
  const original = createPool({ DATABASE_URL: url });
  try { await tick(original, clock, channels); } finally { await original.end(); }
  assert.deepEqual(messages.map(({ userId }) => userId), [userIds[0]]);

  const restarted = createPool({ DATABASE_URL: url });
  context.after(() => restarted.end());
  const runReplicas = () => Promise.all([tick(restarted, clock, channels), tick(pool, clock, channels)]);
  clock.advance(2);
  await runReplicas();
  assert.equal(messages.length, 1);
  for (const seconds of [1, 6, 3, 6, 60]) {
    clock.advance(seconds);
    await runReplicas();
  }
  assert.deepEqual(messages.map(({ userId }) => userId), [userIds[0], userIds[1], userIds[0], userIds[1], userIds[2]]);
  assert.equal(new Set(messages.map(({ idempotencyKey }) => idempotencyKey)).size, 5);
});

test("acknowledgement cancels the previous generation and expiry re-escalates from step one", async (context) => {
  const fixture = await incidentFixture(context, { delays: [3, 6], acknowledgementTimeout: 10 });
  const { pool, clock, organizationId, userIds } = fixture;
  for (const id of userIds) await fixture.addContact(id, "record");
  const id = await trigger(fixture);
  const { channels, messages } = recorder();
  await tick(pool, clock, channels);
  await setIncidentState(pool, clock, organizationId, id, "acknowledged");
  clock.advance(9);
  await setIncidentState(pool, clock, organizationId, id, "acknowledged");
  await tick(pool, clock, channels);
  assert.equal(messages.length, 1);
  clock.advance(1);
  await tick(pool, clock, channels);
  const incident = await readIncident(pool, organizationId, id);
  assert.equal(incident?.state, "triggered");
  assert.deepEqual(messages.map(({ userId }) => userId), [userIds[0], userIds[0]]);
  assert.ok(incident.timeline.some(({ kind }) => kind === "acknowledgement_expired"));
});

test("a failed channel retries with backoff then falls through to another channel and the next step", async (context) => {
  const fixture = await incidentFixture(context, { delays: [10, 10] });
  const { pool, clock, organizationId, userIds } = fixture;
  assert.ok(userIds[0] && userIds[1]);
  await fixture.addContact(userIds[0], "offline");
  await fixture.addContact(userIds[0], "record", 1);
  await fixture.addContact(userIds[1], "record");
  const id = await trigger(fixture);
  const { channels, messages } = recorder();
  const keys: string[] = [];
  channels.set("offline", { send: async ({ idempotencyKey }) => {
    keys.push(idempotencyKey);
    return { status: "retryable", errorCode: "outage" };
  } });
  await tick(pool, clock, channels);
  await tick(pool, clock, channels);
  assert.equal(keys.length, 1);
  clock.advance(1);
  await tick(pool, clock, channels);
  assert.equal(keys.length, 2);
  clock.advance(1);
  await tick(pool, clock, channels);
  assert.equal(keys.length, 2);
  clock.advance(1);
  await tick(pool, clock, channels);
  assert.equal(keys.length, 3);
  assert.equal(new Set(keys).size, 1);
  assert.deepEqual(messages.map(({ userId }) => userId), [userIds[0]]);
  clock.advance(7);
  await tick(pool, clock, channels);
  assert.deepEqual(messages.map(({ userId }) => userId), [userIds[0], userIds[1]]);
  assert.equal((await pool.query("SELECT id FROM delivery_attempts WHERE outcome = 'retryable'")).rowCount, 3);
  assert.ok((await readIncident(pool, organizationId, id))?.timeline.some(({ kind }) => kind === "delivery_failed"));
});

for (const state of ["acknowledged", "resolved"] as const) {
  test(`${state} wins a race against a worker that has claimed a due delivery`, async (context) => {
    const fixture = await incidentFixture(context);
    const { pool, clock, organizationId, userIds } = fixture;
    assert.ok(userIds[0]);
    await fixture.addContact(userIds[0], "record");
    const id = await trigger(fixture);
    const { channels, messages } = recorder();
    await tick(pool, clock, channels, 1);

    const blocker = await pool.connect();
    let ticking: Promise<number> | undefined;
    try {
      await blocker.query("BEGIN");
      const { rows: [backend] } = await blocker.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      assert.ok(backend);
      const locked = await lockIncident(blocker, organizationId, id);
      assert.ok(locked);
      await changeState(blocker, locked, state, clock.now());
      ticking = tick(pool, clock, channels);

      let blocked = false;
      for (let check = 0; check < 100 && !blocked; check++) {
        const { rows: [result] } = await pool.query<{ blocked: boolean }>(`SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND $1 = ANY(pg_blocking_pids(pid))
        ) AS blocked`, [backend.pid]);
        blocked = result?.blocked ?? false;
      }
      assert.equal(blocked, true, "The timer must be waiting on the state transition");
      await blocker.query("COMMIT");
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await ticking;
    }
    clock.advance(60);
    await tick(pool, clock, channels);
    assert.equal(messages.length, 0);
    assert.equal((await readIncident(pool, organizationId, id))?.state, state);
    assert.equal((await pool.query("SELECT id FROM pending_actions")).rowCount, 0);
  });
}

test("a provider acceptance followed by a database rollback reuses the same delivery key after restart", async (context) => {
  const fixture = await incidentFixture(context);
  const { pool, clock, userIds } = fixture;
  assert.ok(userIds[0]);
  await fixture.addContact(userIds[0], "idempotent");
  await trigger(fixture);
  const accepted = new Set<string>();
  const calls: string[] = [];
  const channels = new Map<string, DeliveryChannel>([["idempotent", { send: async ({ idempotencyKey }) => {
    calls.push(idempotencyKey);
    accepted.add(idempotencyKey);
    return { status: "sent" };
  } }]]);

  await tick(pool, clock, channels, 1);
  await pool.query("ALTER TABLE delivery_attempts ADD CONSTRAINT force_rollback CHECK (outcome <> 'sent')");
  await assert.rejects(tick(pool, clock, channels), { code: "23514" });
  assert.equal((await pool.query("SELECT id FROM delivery_attempts")).rowCount, 0);
  await pool.query("ALTER TABLE delivery_attempts DROP CONSTRAINT force_rollback");

  const restarted = createPool({ DATABASE_URL: process.env.ROTABELL_TEST_DATABASE_URL });
  try { await tick(restarted, clock, channels); } finally { await restarted.end(); }
  assert.equal(calls.length, 2);
  assert.equal(accepted.size, 1);
  assert.equal((await pool.query("SELECT id FROM delivery_attempts WHERE outcome = 'sent'")).rowCount, 1);
});

test("one thousand concurrent alerts produce one page for each of ten deduplication keys", { timeout: 15_000 }, async (context) => {
  const fixture = await incidentFixture(context);
  const { pool, clock, organizationId, serviceId, userIds } = fixture;
  assert.ok(userIds[0]);
  await fixture.addContact(userIds[0], "record");
  const results = await Promise.all(Array.from({ length: 1_000 }, (_, i) => ingestEvent(pool, clock, organizationId, serviceId, {
    eventId: `event-${i % 500}`, dedupKey: `stream-${i % 10}`, title: "Website unreachable", kind: "triggered", occurredAt: clock.now(),
  })));
  assert.equal(new Set(results.map((result) => result?.incidentId)).size, 10);
  assert.equal(results.filter((result) => result?.disposition === "duplicate").length, 500);

  const { channels, messages } = recorder();
  await Promise.all([tick(pool, clock, channels), tick(pool, clock, channels), tick(pool, clock, channels)]);
  assert.equal(messages.length, 10);
  assert.equal(new Set(messages.map(({ incidentId }) => incidentId)).size, 10);
});

test("an interrupted delivery with a non-idempotent provider advances to the backup contact", async (context) => {
  const fixture = await incidentFixture(context);
  const { pool, clock, organizationId, userIds } = fixture;
  assert.ok(userIds[0]);
  await fixture.addContact(userIds[0], "live");
  await fixture.addContact(userIds[0], "record", 1);
  const id = await trigger(fixture);
  const { channels, messages } = recorder();
  let liveSends = 0;
  channels.set("live", { replaySafe: false, send: async () => { liveSends++; return { status: "sent" }; } });
  await tick(pool, clock, channels, 1);
  await pool.query("ALTER TABLE delivery_attempts ADD CONSTRAINT force_rollback CHECK (outcome <> 'sent')");
  await assert.rejects(tick(pool, clock, channels), { code: "23514" });
  await pool.query("ALTER TABLE delivery_attempts DROP CONSTRAINT force_rollback");
  assert.equal(liveSends, 1);
  await tick(pool, clock, channels);
  assert.equal(messages.length, 0);

  clock.advance(15);
  const restarted = createPool({ DATABASE_URL: process.env.ROTABELL_TEST_DATABASE_URL });
  try { await tick(restarted, clock, channels); } finally { await restarted.end(); }
  assert.equal(liveSends, 1);
  assert.equal(messages.length, 1);
  assert.ok((await readIncident(pool, organizationId, id))?.timeline.some(({ kind, details }) =>
    kind === "delivery_failed" && details.outcome === "uncertain" && details.errorCode === "interrupted_dispatch"));
});

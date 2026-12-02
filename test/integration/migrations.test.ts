// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { migrateDatabase, rollbackDatabase } from "../../src/db/migrate.js";
import { createPool } from "../../src/db/pool.js";
import { rollbackAll } from "../support/database.js";

test("PostgreSQL core schema migrates from empty, rolls back, and reapplies", async (context) => {
  const url = process.env.ROTABELL_TEST_DATABASE_URL;
  assert.ok(url, "Set ROTABELL_TEST_DATABASE_URL to an empty database dedicated to testing");
  const pool = createPool({ DATABASE_URL: url });
  let applied = false;
  context.after(async () => {
    try {
      if (applied) await rollbackAll(pool);
    } finally {
      await pool.end();
    }
  });

  async function tables() {
    const result = await pool.query<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname = current_schema() ORDER BY tablename",
    );
    return result.rows.map((row) => row.tablename);
  }

  assert.deepEqual(await tables(), [], "The test database schema must be empty");
  assert.equal(await rollbackDatabase(pool), false);

  await Promise.all([migrateDatabase(pool), migrateDatabase(pool)]);
  applied = true;
  const core = [
    "alerts", "contact_methods", "delivery_attempts", "escalation_policies", "incident_events", "incidents",
    "integration_keys", "notifications", "organizations", "pending_actions", "policy_steps", "policy_targets",
    "schedule_layers", "schedule_overrides", "schedule_rotation_members", "schedules", "services", "team_members",
    "teams", "users",
  ];
  const ingress = [...core, "integration_windows"].sort();
  const sessions = [...ingress, "sessions", "sign_in_windows"].sort();
  const withWorker = [...sessions, "worker_heartbeat"];
  const withSignup = [...withWorker, "signup_tokens"].sort();
  const withBilling = [...withSignup, "billing_checkouts", "billing_receipts"].sort();
  const all = [...withBilling, "phone_action_tokens", "phone_credit_grants", "phone_usage_ledger", "phone_verifications", "phone_warning_receipts"].sort();
  assert.deepEqual(await tables(), all);
  const ledger = await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations");
  assert.equal(ledger.rows[0]?.count, 9);

  assert.equal(await rollbackDatabase(pool), true);
  assert.deepEqual(await tables(), withBilling);
  await assert.rejects(pool.query("SELECT verified_at FROM contact_methods"), { code: "42703" });

  assert.equal(await rollbackDatabase(pool), true);
  assert.deepEqual(await tables(), withSignup);

  assert.equal(await rollbackDatabase(pool), true);
  await assert.rejects(pool.query("SELECT plan FROM organizations"), { code: "42703" });

  assert.equal(await rollbackDatabase(pool), true);
  assert.deepEqual(await tables(), withWorker);

  assert.equal(await rollbackDatabase(pool), true);
  assert.deepEqual(await tables(), sessions);

  assert.equal(await rollbackDatabase(pool), true);
  assert.deepEqual(await tables(), ingress);

  assert.equal(await rollbackDatabase(pool), true);
  await assert.rejects(pool.query("SELECT dispatch_id FROM notifications"), { code: "42703" });

  assert.equal(await rollbackDatabase(pool), true);
  assert.deepEqual(await tables(), core);

  assert.equal(await rollbackDatabase(pool), true);
  applied = false;
  assert.deepEqual(await tables(), []);
  assert.equal(await rollbackDatabase(pool), false);

  await migrateDatabase(pool);
  applied = true;
  assert.deepEqual(await tables(), all);
  assert.equal((await pool.query("SELECT dispatch_id FROM notifications")).rowCount, 0);
});

// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { readPolicy } from "../../src/engine/policy.js";
import { importPlan } from "../../src/imports/apply.js";
import { planImport } from "../../src/imports/plan.js";
import { freshDatabase, insertId } from "../support/database.js";

test("previews and safely applies both provider exports to PostgreSQL", async (context) => {
  const pool = await freshDatabase(context);
  const organizationId = await insertId(pool, "INSERT INTO organizations (name) VALUES ('Import') RETURNING id");
  const teamId = await insertId(pool, "INSERT INTO teams (organization_id, name) VALUES ($1, 'Ops') RETURNING id", [organizationId]);
  const bea = await insertId(pool, "INSERT INTO users (organization_id, display_name, email) VALUES ($1, 'Bea', 'bea@example.test') RETURNING id", [organizationId]);
  await insertId(pool, "INSERT INTO users (organization_id, display_name, email) VALUES ($1, 'Alex', 'alex@example.test') RETURNING id", [organizationId]);
  for (const provider of ["grafana-oncall", "opsgenie"] as const) {
    const data = JSON.parse(await readFile(new URL(`../../../test/fixtures/${provider}.json`, import.meta.url), "utf8"));
    const plan = planImport(provider, data);
    const preview = await importPlan(pool, organizationId, teamId, plan);
    assert.equal(preview.schedules.length, 1);
    assert.equal(preview.policies.length, 1);
    assert.equal((await pool.query("SELECT id FROM schedules WHERE name = $1", [preview.schedules[0]])).rowCount, 0);
    assert.deepEqual(await importPlan(pool, organizationId, teamId, plan, true), { ...preview, applied: true });
    const id = (await pool.query<{ id: string }>("SELECT id FROM escalation_policies WHERE name = $1", [preview.policies[0]])).rows[0]?.id;
    assert.ok(id);
    const policy = await readPolicy(pool, organizationId, id);
    assert.deepEqual(policy.steps[1]?.targets, [{ userId: bea }]);
    assert.equal(policy.fallback, null);
    const replay = await importPlan(pool, organizationId, teamId, plan, true);
    assert.deepEqual(replay.schedules, []);
    assert.deepEqual(replay.policies, []);
  }
  assert.equal((await pool.query("SELECT id FROM schedules")).rowCount, 2);
  assert.equal((await pool.query("SELECT id FROM escalation_policies")).rowCount, 2);
});

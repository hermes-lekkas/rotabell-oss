// SPDX-License-Identifier: AGPL-3.0-only

import type { TestContext } from "node:test";
import { freshDatabase, insertId, TestClock } from "./database.js";

export async function incidentFixture(
  context: TestContext,
  options: { delays?: number[]; repeat?: number; acknowledgementTimeout?: number } = {},
) {
  const pool = await freshDatabase(context);
  const organizationId = await insertId(pool, "INSERT INTO organizations (name) VALUES ('Ops') RETURNING id");
  const teamId = await insertId(pool, "INSERT INTO teams (organization_id, name) VALUES ($1, 'On-call') RETURNING id", [organizationId]);
  const policyId = await insertId(pool, `INSERT INTO escalation_policies
    (organization_id, team_id, name, repeat_count, acknowledgement_timeout_seconds)
    VALUES ($1, $2, 'Primary', $3, $4) RETURNING id`, [organizationId, teamId, options.repeat ?? 0, options.acknowledgementTimeout]);
  const delays = options.delays ?? [30];
  const userIds = [];
  for (const [index, delay] of [...delays, 0].entries()) {
    const userId = await insertId(pool, `INSERT INTO users (organization_id, email, display_name)
      VALUES ($1, $2, $3) RETURNING id`, [organizationId, `person${index}@example.test`, `Person ${index}`]);
    userIds.push(userId);
    const position = index === delays.length ? -1 : index;
    await pool.query("INSERT INTO policy_steps VALUES ($1, $2, $3, $4)", [organizationId, policyId, position, delay]);
    await pool.query(`INSERT INTO policy_targets (organization_id, policy_id, step_position, user_id)
      VALUES ($1, $2, $3, $4)`, [organizationId, policyId, position, userId]);
  }
  const createService = (name: string) => insertId(pool, `INSERT INTO services (organization_id, team_id, policy_id, name)
    VALUES ($1, $2, $3, $4) RETURNING id`, [organizationId, teamId, policyId, name]);

  const serviceId = await createService("Website");
  const addContact = (userId: string, channel: string, priority = 0) => insertId(pool, `INSERT INTO contact_methods
    (organization_id, user_id, channel, destination, priority) VALUES ($1, $2, $3, $2::uuid::text, $4) RETURNING id`,
  [organizationId, userId, channel, priority]);
  return { pool, clock: new TestClock(), organizationId, teamId, policyId, userIds, createService, serviceId, addContact };
}

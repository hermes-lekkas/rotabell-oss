// SPDX-License-Identifier: AGPL-3.0-only

import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { transact } from "../db/transaction.js";
import { identifier, timestamp } from "./http.js";
import { hashPassword, passwordInput } from "./password.js";

export const named = z.object({ name: z.string().trim().min(1).max(200) });
export const userInput = z.object({ teamId: identifier.optional(), email: z.email().max(254), displayName: named.shape.name,
  password: passwordInput.optional(), role: z.enum(["member", "admin"]).default("member") });
export const contactInput = z.object({
  channel: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/), destination: z.string().min(1).max(4096),
  priority: z.int().min(0).max(65535).default(0),
});

export const scheduleInput = named.extend({
  timezone: z.string().max(128).refine((value) => {
    if (/^[+-]/.test(value)) return false;
    try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; } catch { return false; }
  }, "An IANA timezone is required"),
  layers: z.array(z.object({
    startDate: z.iso.date(),
    handoffTime: z.iso.time().max(15, "Handoff time supports up to six fractional digits"),
    shiftDays: z.int().min(1).max(366),
    users: z.array(identifier).min(1).max(100),
  })).min(1).max(20),
});
export const overrideInput = z.object({ userId: identifier, start: timestamp, end: timestamp })
  .refine(({ start, end }) => end > start, { path: ["end"], message: "End must be after start" });

const target = z.union([z.strictObject({ userId: identifier }), z.strictObject({ scheduleId: identifier })]);
const targets = z.array(target).min(1).max(100);
const seconds = z.int().min(0).max(2_592_000);
export const policyInput = named.extend({
  steps: z.array(z.object({ delaySeconds: seconds, targets })).min(1).max(25),
  fallback: targets, repeat: z.int().min(0).max(20).default(0),
  acknowledgementTimeout: seconds.min(1).optional(),
});
export const serviceInput = named.extend({ policyId: identifier });

export async function insert(client: Pool | PoolClient, sql: string, values: unknown[]) {
  const { rows: [result] } = await client.query<{ id: string }>(sql, values);
  if (!result) throw new Error("Insert returned no row");
  return result;
}

export async function createUser(database: Pool | PoolClient, organizationId: string, data: z.infer<typeof userInput>) {
  const password = data.password ? await hashPassword(data.password) : null;
  async function save(client: PoolClient) {
    const user = await insert(client, `INSERT INTO users (organization_id, email, display_name, password_hash, role)
      VALUES ($1, $2, $3, $4, $5) RETURNING id`, [organizationId, data.email.toLowerCase(), data.displayName, password, data.role]);
    if (data.teamId) await client.query("INSERT INTO team_members VALUES ($1, $2, $3)", [organizationId, data.teamId, user.id]);
    return user;
  }
  return "release" in database ? save(database) : transact(database, save);
}

export function saveSchedule(database: Pool | PoolClient, organizationId: string, teamId: string, data: z.infer<typeof scheduleInput>, scheduleId?: string) {
  async function save(client: PoolClient) {
    const args = [organizationId, teamId, data.name, data.timezone];
    const schedule = scheduleId
      ? (await client.query<{ id: string }>(`UPDATE schedules SET name = $3, timezone = $4
          WHERE (organization_id, team_id, id) = ($1, $2, $5) RETURNING id`, [...args, scheduleId])).rows[0]
      : await insert(client, "INSERT INTO schedules (organization_id, team_id, name, timezone) VALUES ($1, $2, $3, $4) RETURNING id", args);
    if (!schedule) return null;
    if (scheduleId) {
      await client.query(`DELETE FROM schedule_rotation_members m USING schedule_layers l
        WHERE (m.organization_id, m.layer_id) = (l.organization_id, l.id) AND (l.organization_id, l.schedule_id) = ($1, $2)`, [organizationId, scheduleId]);
      await client.query("DELETE FROM schedule_layers WHERE (organization_id, schedule_id) = ($1, $2)", [organizationId, scheduleId]);
    }
    for (const layer of data.layers) {
      const { id } = await insert(client, `INSERT INTO schedule_layers
        (organization_id, schedule_id, starts_on, handoff_local_time, shift_days) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [organizationId, schedule.id, layer.startDate, layer.handoffTime, layer.shiftDays]);
      await client.query(`INSERT INTO schedule_rotation_members (organization_id, layer_id, position, user_id)
        SELECT $1, $2, i - 1, user_id FROM unnest($3::uuid[]) WITH ORDINALITY AS members(user_id, i)`,
      [organizationId, id, layer.users]);
    }
    return schedule;
  }
  return "release" in database ? save(database) : transact(database, save);
}

export function savePolicy(database: Pool | PoolClient, organizationId: string, teamId: string, data: z.infer<typeof policyInput>, policyId?: string) {
  async function save(client: PoolClient) {
    const args = [organizationId, teamId, data.name, data.repeat, data.acknowledgementTimeout];
    const policy = policyId
      ? (await client.query<{ id: string }>(`UPDATE escalation_policies SET name = $3, repeat_count = $4, acknowledgement_timeout_seconds = $5
          WHERE (organization_id, team_id, id) = ($1, $2, $6) RETURNING id`, [...args, policyId])).rows[0]
      : await insert(client, `INSERT INTO escalation_policies
          (organization_id, team_id, name, repeat_count, acknowledgement_timeout_seconds) VALUES ($1, $2, $3, $4, $5) RETURNING id`, args);
    if (!policy) return null;
    if (policyId) {
      await client.query("DELETE FROM policy_targets WHERE (organization_id, policy_id) = ($1, $2)", [organizationId, policyId]);
      await client.query("DELETE FROM policy_steps WHERE (organization_id, policy_id) = ($1, $2)", [organizationId, policyId]);
    }
    const steps = data.fallback.length ? [...data.steps, { delaySeconds: 0, targets: data.fallback }] : data.steps;
    for (const [index, step] of steps.entries()) {
      const position = index === data.steps.length ? -1 : index;
      await client.query("INSERT INTO policy_steps VALUES ($1, $2, $3, $4)", [organizationId, policy.id, position, step.delaySeconds]);
      await client.query(`INSERT INTO policy_targets (organization_id, policy_id, step_position, user_id, schedule_id)
        SELECT $1, $2, $3, user_id, schedule_id FROM unnest($4::uuid[], $5::uuid[]) AS entries(user_id, schedule_id)`,
      [organizationId, policy.id, position, step.targets.map((t) => "userId" in t ? t.userId : null),
        step.targets.map((t) => "scheduleId" in t ? t.scheduleId : null)]);
    }
    return policy;
  }
  return "release" in database ? save(database) : transact(database, save);
}

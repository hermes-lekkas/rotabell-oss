// SPDX-License-Identifier: AGPL-3.0-only

import type { Pool } from "pg";
import { savePolicy, saveSchedule } from "../api/configuration.js";
import { transact } from "../db/transaction.js";
import type { Target } from "../engine/policy.js";
import type { ImportPlan } from "./plan.js";

export function importPlan(pool: Pool, organizationId: string, teamId: string, plan: ImportPlan, apply = false) {
  return transact(pool, async (client) => {
    const team = [organizationId, teamId];
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`rotabell-import:${organizationId}:${teamId}`]);
    if (!(await client.query("SELECT id FROM teams WHERE (organization_id, id) = ($1, $2)", team)).rowCount) {
      throw new Error("The target team does not exist in this organization");
    }
    const directory = await client.query<{ id: string; email: string }>("SELECT id, email FROM users WHERE organization_id = $1", [organizationId]);
    const users = new Map(directory.rows.map(({ id, email }) => [email.toLowerCase(), id]));
    const user = (email: string) => {
      const id = users.get(email);
      if (!id) throw new Error("a recipient must be added to the organization first");
      return id;
    };
    const existing = await client.query<{ name: string; kind: "schedule" | "policy" }>(`
      SELECT name, 'schedule' AS kind FROM schedules WHERE (organization_id, team_id) = ($1, $2)
      UNION ALL SELECT name, 'policy' AS kind FROM escalation_policies WHERE (organization_id, team_id) = ($1, $2)`, team);
    const reserved = new Set(existing.rows.map(({ kind, name }) => `${kind}:${name.toLowerCase()}`));
    const result = { applied: apply, schedules: [] as string[], policies: [] as string[], warnings: [...plan.warnings] };
    const scheduleIds = new Map<string, string>();
    const skip = (name: string, error: unknown) => result.warnings.push(`Skipped ${name} (${(error as Error).message})`);

    for (const schedule of plan.schedules) {
      const nameKey = `schedule:${schedule.name.toLowerCase()}`;
      let layers: typeof schedule.layers;
      try {
        if (reserved.has(nameKey)) throw new Error("a schedule with this name already exists");
        layers = schedule.layers.map((layer) => ({ ...layer, users: layer.users.map(user) }));
      } catch (error) {
        skip(schedule.name, error);
        continue;
      }
      const saved = apply ? await saveSchedule(client, organizationId, teamId, { ...schedule, layers }) : null;
      if (apply && !saved) throw new Error("The imported schedule could not be saved");
      scheduleIds.set(schedule.sourceId, saved?.id ?? schedule.sourceId);
      reserved.add(nameKey);
      result.schedules.push(schedule.name);
    }
    for (const policy of plan.policies) {
      const nameKey = `policy:${policy.name.toLowerCase()}`;
      let steps: { delaySeconds: number; targets: Target[] }[];
      try {
        if (reserved.has(nameKey)) throw new Error("a policy with this name already exists");
        steps = policy.steps.map(({ targets, delaySeconds }) => ({ delaySeconds, targets: targets.map((target): Target => {
          if ("email" in target) return { userId: user(target.email) };
          const scheduleId = scheduleIds.get(target.schedule);
          if (!scheduleId) throw new Error("a referenced schedule was skipped");
          return { scheduleId };
        }) }));
      } catch (error) {
        skip(policy.name, error);
        continue;
      }
      if (apply && !await savePolicy(client, organizationId, teamId, { ...policy, steps, fallback: [] })) {
        throw new Error("The imported policy could not be saved");
      }
      reserved.add(nameKey);
      result.policies.push(policy.name);
    }
    return result;
  });
}

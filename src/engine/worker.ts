// SPDX-License-Identifier: AGPL-3.0-only

import type { Pool, PoolClient } from "pg";
import { transact } from "../db/transaction.js";
import { scheduleAction } from "./actions.js";
import type { ActionKind } from "./actions.js";
import { deliver } from "./delivery.js";
import type { Channels, DeliveryProgress } from "./delivery.js";
import { recordTick } from "./heartbeat.js";
import { appendEvent, changeState, lockIncident } from "./incidents.js";
import type { Clock, Incident } from "./incidents.js";
import { recipients } from "./recipients.js";

interface PendingAction {
  organization_id: string;
  id: string;
  incident_id: string;
  notification_id: string | null;
  kind: ActionKind;
  generation: number;
  cycle: number;
  step_position: number;
}

async function escalate(client: PoolClient, incident: Incident, action: PendingAction, now: Date) {
  const { steps, repeat, fallback } = incident.policy_plan;
  const position = steps.findIndex((step) => step.position === action.step_position);
  const step = action.step_position === -1 ? fallback : steps[position];
  if (!step) throw new Error("Pending escalation refers to a missing policy step");

  const userIds = await recipients(client, incident.organization_id, step.targets, now);
  const { rows } = await client.query<{ id: string; user_id: string }>(`INSERT INTO notifications
    (organization_id, incident_id, generation, cycle, step_position, status, created_at, user_id, contact_ids)
    SELECT $1, $2, $3, $4, $5, 'pending', $6, u.id, ARRAY(
      SELECT c.id FROM contact_methods c WHERE (c.organization_id, c.user_id) = (u.organization_id, u.id)
        AND c.enabled ORDER BY c.priority, c.id
    ) FROM users u WHERE u.organization_id = $1 AND u.id = ANY($7::uuid[])
    ON CONFLICT DO NOTHING RETURNING id, user_id`,
  [incident.organization_id, incident.id, action.generation, action.cycle, step.position, now, userIds]);
  await appendEvent(client, incident, "escalation_step", now, { position: step.position, cycle: action.cycle, userIds: rows.map((row) => row.user_id) });
  for (const { id } of rows) await scheduleAction(client, incident, { kind: "deliver", nextRunAt: now, notificationId: id });

  const anotherCycle = step.position !== -1 && !steps[position + 1] && action.cycle < repeat;
  const next = step.position === -1 ? null : steps[position + 1] ?? (anotherCycle ? steps[0] : fallback);
  if (next) {
    await scheduleAction(client, incident, {
      kind: "escalate", position: next.position, cycle: action.cycle + Number(anotherCycle),
      nextRunAt: new Date(now.getTime() + step.delaySeconds * 1_000),
    });
  } else {
    await appendEvent(client, incident, "escalation_exhausted", now);
  }
}

async function execute(client: PoolClient, action: PendingAction, clock: Clock, channels: Channels, dispatchId?: string) {
  const incident = await lockIncident(client, action.organization_id, action.incident_id);
  if (!incident || incident.generation !== action.generation) return;
  const now = clock.now();

  if (action.kind === "ack_expire" && incident.state === "acknowledged") {
    const resumed = await changeState(client, incident, "triggered", now, "acknowledgement_expired");
    await scheduleAction(client, resumed, { kind: "escalate", nextRunAt: now });
    return;
  }
  if (incident.state !== "triggered") return;
  if (action.kind === "escalate") await escalate(client, incident, action, now);
  if (action.kind === "deliver" && action.notification_id) return deliver(client, incident, action.notification_id, channels, now, dispatchId);
}

async function advanceAction(client: PoolClient, action: PendingAction, progress: DeliveryProgress | undefined) {
  if (progress?.keep) return;
  const key = [action.organization_id, action.id];
  if (progress?.nextRunAt) await client.query("UPDATE pending_actions SET next_run_at = $3 WHERE (organization_id, id) = ($1, $2)",
    [...key, progress.nextRunAt]);
  else await client.query("DELETE FROM pending_actions WHERE (organization_id, id) = ($1, $2)", key);
}

export async function tick(pool: Pool, clock: Clock, channels: Channels, limit = 100) {
  let processed = 0;
  for (; processed < limit; processed++) {
    const claimed = await transact(pool, async (client) => {
      const { rows: [action] } = await client.query<PendingAction>(`SELECT * FROM pending_actions WHERE next_run_at <= $1
        ORDER BY next_run_at, (kind = 'deliver') DESC, id LIMIT 1 FOR UPDATE SKIP LOCKED`, [clock.now()]);
      if (!action) return;
      const progress = await execute(client, action, clock, channels);
      await advanceAction(client, action, progress);
      return { action, dispatchId: progress?.dispatchId };
    });
    if (!claimed) break;
    if (claimed.dispatchId) {
      await transact(pool, async (client) => {
        const { rows: [action] } = await client.query<PendingAction>(
          "SELECT * FROM pending_actions WHERE (organization_id, id) = ($1, $2) FOR UPDATE",
          [claimed.action.organization_id, claimed.action.id],
        );
        if (action) await advanceAction(client, action, await execute(client, action, clock, channels, claimed.dispatchId));
      });
    }
  }
  await recordTick(pool, clock);
  return processed;
}

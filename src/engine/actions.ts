// SPDX-License-Identifier: AGPL-3.0-only

import type { PoolClient } from "pg";

export type ActionKind = "escalate" | "ack_expire" | "deliver";

export interface IncidentVersion {
  organization_id: string;
  id: string;
  generation: number;
}

export async function scheduleAction(client: PoolClient, incident: IncidentVersion, action: {
  kind: ActionKind;
  nextRunAt: Date;
  cycle?: number;
  position?: number;
  notificationId?: string;
}) {
  await client.query(`INSERT INTO pending_actions
    (organization_id, incident_id, generation, kind, next_run_at, cycle, step_position, notification_id)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT DO NOTHING`, [
    incident.organization_id, incident.id, incident.generation, action.kind, action.nextRunAt,
    action.cycle ?? 0, action.position ?? 0, action.notificationId ?? null,
  ]);
}

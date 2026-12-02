// SPDX-License-Identifier: AGPL-3.0-only

import type { Pool, PoolClient } from "pg";
import type { Target } from "./policy.js";
import { onCallUsers } from "./schedule.js";
import type { RotationLayer } from "./schedule.js";

export async function readSchedule(client: PoolClient | Pool, organizationId: string, scheduleId: string, at: Date) {
  const { rows: [schedule] } = await client.query<{ timezone: string; layers: RotationLayer[]; overrideUser: string | null }>(`
    SELECT s.timezone,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('startDate', to_char(l.starts_on, 'YYYY-MM-DD'),
         'handoffTime', l.handoff_local_time::text, 'shiftDays', l.shift_days, 'users', ARRAY(
           SELECT m.user_id FROM schedule_rotation_members m
           WHERE (m.organization_id, m.layer_id) = (l.organization_id, l.id) ORDER BY m.position
         )) ORDER BY l.id), '[]'::jsonb) FROM schedule_layers l
       WHERE (l.organization_id, l.schedule_id) = (s.organization_id, s.id)) AS layers,
      (SELECT o.user_id FROM schedule_overrides o WHERE (o.organization_id, o.schedule_id) = (s.organization_id, s.id)
        AND o.starts_at <= $3 AND $3 < o.ends_at ORDER BY o.created_at DESC, o.id DESC LIMIT 1) AS "overrideUser"
    FROM schedules s WHERE (s.organization_id, s.id) = ($1, $2)`, [organizationId, scheduleId, at]);
  if (!schedule) return null;
  const { timezone, layers, overrideUser } = schedule;
  const userIds = overrideUser ? [overrideUser] : onCallUsers({ timezone, layers, overrides: [] }, at);
  return { timezone, layers, userIds };
}

export async function readOnCall(client: PoolClient | Pool, organizationId: string, scheduleId: string, at: Date) {
  return (await readSchedule(client, organizationId, scheduleId, at))?.userIds ?? null;
}

export async function recipients(client: PoolClient, organizationId: string, targets: Target[], now: Date) {
  const users = new Set<string>();
  const schedules = new Set<string>();
  for (const target of targets) {
    if ("userId" in target) users.add(target.userId);
    else schedules.add(target.scheduleId);
  }
  for (const schedule of schedules) {
    for (const user of (await readOnCall(client, organizationId, schedule, now)) ?? []) users.add(user);
  }
  return [...users];
}

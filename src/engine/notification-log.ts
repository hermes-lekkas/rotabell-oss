// SPDX-License-Identifier: AGPL-3.0-only

import type { Pool } from "pg";

export async function notificationLog(pool: Pool, organizationId: string, incidentId: string, historyStart: Date | null = null) {
  const { rows: [result] } = await pool.query<{ notifications: unknown[] }>(`
    SELECT coalesce((SELECT jsonb_agg(jsonb_build_object('id', n.id, 'userId', n.user_id, 'status', n.status,
      'position', n.step_position, 'cycle', n.cycle, 'createdAt', n.created_at, 'attempts', coalesce((
        SELECT jsonb_agg(jsonb_build_object('channel', a.channel, 'number', a.attempt_number, 'outcome', a.outcome,
          'errorCode', a.error_code, 'attemptedAt', a.attempted_at) ORDER BY a.attempted_at, a.attempt_number, a.id)
        FROM delivery_attempts a WHERE (a.organization_id, a.notification_id) = (n.organization_id, n.id)
      ), '[]'::jsonb)) ORDER BY n.created_at, n.id)
      FROM notifications n WHERE (n.organization_id, n.incident_id) = (i.organization_id, i.id)), '[]'::jsonb) AS notifications
    FROM incidents i WHERE (i.organization_id, i.id) = ($1, $2)
      AND ($3::timestamptz IS NULL OR i.state <> 'resolved' OR i.resolved_at >= $3)`, [organizationId, incidentId, historyStart]);
  return result ?? null;
}

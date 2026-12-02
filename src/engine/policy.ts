// SPDX-License-Identifier: AGPL-3.0-only

import type { Pool, PoolClient } from "pg";

export type Target = { userId: string } | { scheduleId: string };

export interface Step {
  position: number;
  delaySeconds: number;
  targets: Target[];
}

export interface PolicyPlan {
  repeat: number;
  acknowledgementTimeout: number | null;
  steps: Step[];
  fallback: Step | null;
}

export async function readPolicy(client: PoolClient | Pool, organizationId: string, policyId: string): Promise<PolicyPlan> {
  const { rows } = await client.query<Step & { repeat: number; acknowledgementTimeout: number | null }>(`
    SELECT s.position, s.delay_seconds AS "delaySeconds", p.repeat_count AS repeat,
           p.acknowledgement_timeout_seconds AS "acknowledgementTimeout",
           coalesce(jsonb_agg(CASE WHEN t.user_id IS NOT NULL THEN jsonb_build_object('userId', t.user_id)
               ELSE jsonb_build_object('scheduleId', t.schedule_id) END ORDER BY t.id)
             FILTER (WHERE t.id IS NOT NULL), '[]'::jsonb) AS targets
    FROM escalation_policies p
    JOIN policy_steps s ON (s.organization_id, s.policy_id) = (p.organization_id, p.id)
    LEFT JOIN policy_targets t ON (t.organization_id, t.policy_id, t.step_position) = (s.organization_id, s.policy_id, s.position)
    WHERE (p.organization_id, p.id) = ($1, $2)
    GROUP BY p.organization_id, p.id, s.position, s.delay_seconds
    ORDER BY s.position`, [organizationId, policyId]);
  const steps = rows.map(({ position, delaySeconds, targets }) => ({ position, delaySeconds, targets }));
  const first = rows[0];
  if (!first || !steps.some(({ position }) => position === 0)) throw new Error("Service has no first escalation step");
  return {
    repeat: first.repeat,
    acknowledgementTimeout: first.acknowledgementTimeout,
    steps: steps.filter(({ position }) => position >= 0),
    fallback: steps.find(({ position }) => position === -1) ?? null,
  };
}

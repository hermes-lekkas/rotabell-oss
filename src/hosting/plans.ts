// SPDX-License-Identifier: AGPL-3.0-only

import type { Pool, PoolClient } from "pg";
import { transact } from "../db/transaction.js";

const limits = {
  free: { users: 3, services: 5, historyDays: 30 },
  team: { users: 10, services: null, historyDays: 365 },
  pro: { users: 30, services: null, historyDays: 365 },
} as const;
export type HostedPlan = keyof typeof limits;
type Resource = "users" | "services";

export class PlanLimitReached extends Error {
  constructor(resource: Resource, limit: number) { super(`Your plan allows up to ${limit} ${resource}`); }
}

export async function readPlan(pool: Pool, organizationId: string): Promise<HostedPlan | null> {
  const { rows: [organization] } = await pool.query<{ plan: HostedPlan }>("SELECT plan FROM organizations WHERE id = $1", [organizationId]);
  return organization?.plan ?? null;
}

export function historyStart(plan: HostedPlan | null, now: Date) {
  return plan ? new Date(now.getTime() - limits[plan].historyDays * 86_400_000) : null;
}

export function createWithinPlan<T>(pool: Pool, hosted: boolean | undefined, organizationId: string, resource: Resource,
  create: (connection: Pool | PoolClient) => Promise<T>) {
  if (!hosted) return create(pool);
  return transact(pool, async (client) => {
    const { rows: [organization] } = await client.query<{ plan: HostedPlan }>("SELECT plan FROM organizations WHERE id = $1 FOR UPDATE", [organizationId]);
    if (!organization) return null;
    const limit = limits[organization.plan][resource];
    if (limit !== null) {
      const { rows: [total] } = await client.query<{ count: number }>(`SELECT count(*)::int AS count FROM ${resource} WHERE organization_id = $1`, [organizationId]);
      if (total && total.count >= limit) throw new PlanLimitReached(resource, limit);
    }
    return create(client);
  });
}

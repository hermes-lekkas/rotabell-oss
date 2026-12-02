// SPDX-License-Identifier: AGPL-3.0-only

import type { Pool } from "pg";
import { readPolicy } from "../engine/policy.js";
import { readSchedule } from "../engine/recipients.js";
import { historyStart } from "../hosting/plans.js";
import type { HostedPlan } from "../hosting/plans.js";

interface Named { id: string; name: string }
interface TeamResource extends Named { teamId: string }
export interface BrowserOptions {
  telegramConfigured?: boolean;
  vapidPublicKey?: string;
  billingConfigured?: boolean;
  twilioConfigured?: boolean;
  topupConfigured?: boolean;
}

export async function readDashboard(pool: Pool, organizationId: string, at: Date, browser: BrowserOptions, plan: HostedPlan | null = null) {
  const bind = [organizationId];
  const [organization, teams, users, contacts, schedules, overrides, policies, services, integrations, incidents] = await Promise.all([
    pool.query<Named>("SELECT id, name FROM organizations WHERE id = $1", bind),
    pool.query<Named>("SELECT id, name FROM teams WHERE organization_id = $1 ORDER BY name, id", bind),
    pool.query<{ id: string; displayName: string; email: string; role: string; teamIds: string[] }>(`
      SELECT id, display_name AS "displayName", email, role, ARRAY(SELECT m.team_id FROM team_members m
      WHERE (m.organization_id, m.user_id) = (u.organization_id, u.id) ORDER BY m.team_id) AS "teamIds"
      FROM users u WHERE organization_id = $1 ORDER BY display_name, id`, bind),
    pool.query<{ id: string; userId: string; channel: string; destination: string | null; priority: number; enabled: boolean; verified: boolean }>(`
      SELECT id, user_id AS "userId", channel,
        CASE WHEN channel = 'email' THEN destination
             WHEN channel IN ('sms', 'voice') THEN left(destination, 3) || '••••' || right(destination, 4)
             ELSE NULL END AS destination,
        priority, enabled, verified_at IS NOT NULL AS verified
      FROM contact_methods WHERE organization_id = $1 ORDER BY priority, id`, bind),
    pool.query<TeamResource>("SELECT id, team_id AS \"teamId\", name FROM schedules WHERE organization_id = $1 ORDER BY name, id", bind),
    pool.query<{ id: string; scheduleId: string; userId: string; start: Date; end: Date }>(`SELECT id, schedule_id AS "scheduleId",
      user_id AS "userId", starts_at AS start, ends_at AS end FROM schedule_overrides WHERE organization_id = $1 ORDER BY starts_at DESC, id`, bind),
    pool.query<TeamResource>("SELECT id, team_id AS \"teamId\", name FROM escalation_policies WHERE organization_id = $1 ORDER BY name, id", bind),
    pool.query<TeamResource & { policyId: string }>(`SELECT id, team_id AS "teamId", name, policy_id AS "policyId"
      FROM services WHERE organization_id = $1 ORDER BY name, id`, bind),
    pool.query<Named & { serviceId: string; provider: string; revoked: boolean }>(`SELECT id, service_id AS "serviceId", name, provider,
      revoked_at IS NOT NULL AS revoked FROM integration_keys WHERE organization_id = $1 ORDER BY name, id`, bind),
    pool.query<{ id: string; serviceId: string; title: string; state: "triggered" | "acknowledged" | "resolved"; createdAt: Date }>(`
      SELECT id, service_id AS "serviceId", title, state, created_at AS "createdAt" FROM incidents
      WHERE organization_id = $1 AND ($2::timestamptz IS NULL OR state <> 'resolved' OR resolved_at >= $2)
      ORDER BY created_at DESC, id LIMIT 100`, [organizationId, historyStart(plan, at)]),
  ]);
  return {
    organization: organization.rows[0] ?? null, teams: teams.rows, users: users.rows, contacts: contacts.rows,
    schedules: await Promise.all(schedules.rows.map(async (schedule) => ({
      ...schedule, ...(await readSchedule(pool, organizationId, schedule.id, at)),
    }))),
    overrides: overrides.rows,
    policies: await Promise.all(policies.rows.map(async (policy) => ({ ...policy, ...await readPolicy(pool, organizationId, policy.id) }))),
    services: services.rows, integrations: integrations.rows, incidents: incidents.rows, browser, plan,
  };
}

export type Dashboard = Awaited<ReturnType<typeof readDashboard>>;

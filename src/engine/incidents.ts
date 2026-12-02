// SPDX-License-Identifier: AGPL-3.0-only

import type { Pool, PoolClient } from "pg";
import { transact } from "../db/transaction.js";
import { scheduleAction } from "./actions.js";
import type { IncidentVersion } from "./actions.js";
import { readPolicy } from "./policy.js";
import type { PolicyPlan } from "./policy.js";

export interface Clock { now(): Date }
export const systemClock: Clock = { now: () => new Date() };

export interface AlertEvent {
  eventId: string;
  dedupKey: string;
  title: string;
  kind: "triggered" | "resolved";
  occurredAt: Date;
}

const maxClockSkewSeconds = 300;
export class InvalidEventTime extends Error {
  constructor() { super("Event timestamps must be valid and at most five minutes ahead of Rotabell"); }
}

export function validateEventTime(occurredAt: Date, receivedAt: Date) {
  if (!Number.isFinite(occurredAt.getTime()) || occurredAt.getTime() - receivedAt.getTime() > maxClockSkewSeconds * 1_000) {
    throw new InvalidEventTime();
  }
}

type State = "triggered" | "acknowledged" | "resolved";

export interface Incident extends IncidentVersion {
  state: State;
  service_id: string;
  title: string;
  policy_plan: PolicyPlan;
  resolved_at: Date | null;
}

export interface IngestResult {
  disposition: "processed" | "duplicate" | "ignored";
  incidentId: string | null;
}

export async function appendEvent(client: PoolClient, incident: IncidentVersion, kind: string, now: Date, details = {}) {
  await client.query(`INSERT INTO incident_events (organization_id, incident_id, kind, details, created_at)
    VALUES ($1, $2, $3, $4, $5)`, [incident.organization_id, incident.id, kind, details, now]);
}

export async function changeState(client: PoolClient, incident: Incident, state: State, now: Date, kind: string = state, details = {}) {
  const { rows: [updated] } = await client.query<Incident>(`UPDATE incidents SET state = $3, generation = generation + 1,
    acknowledged_at = CASE $3 WHEN 'acknowledged' THEN $4::timestamptz WHEN 'triggered' THEN NULL ELSE acknowledged_at END,
    resolved_at = CASE WHEN $3 = 'resolved' THEN $4::timestamptz ELSE NULL END
    WHERE (organization_id, id) = ($1, $2) RETURNING *`, [incident.organization_id, incident.id, state, now]);
  if (!updated) throw new Error("Incident disappeared during a state change");
  await client.query(`UPDATE notifications SET status = 'cancelled'
    WHERE (organization_id, incident_id) = ($1, $2) AND status = 'pending'`, [incident.organization_id, incident.id]);
  await appendEvent(client, updated, kind, now, details);
  return updated;
}

export async function lockIncident(client: PoolClient, organizationId: string, incidentId: string) {
  const { rows: [incident] } = await client.query<Incident>(
    "SELECT * FROM incidents WHERE (organization_id, id) = ($1, $2) FOR NO KEY UPDATE", [organizationId, incidentId],
  );
  return incident;
}

export function setIncidentState(pool: Pool, clock: Clock, organizationId: string, incidentId: string,
  state: Exclude<State, "triggered">, notification?: { generation: number; userId: string }, historyStart: Date | null = null) {
  return transact(pool, async (client) => {
    const incident = await lockIncident(client, organizationId, incidentId);
    if (!incident) return null;
    if (historyStart && incident.state === "resolved" && (!incident.resolved_at || incident.resolved_at < historyStart)) return null;
    if (notification && incident.state !== "resolved" && incident.generation !== notification.generation) {
      const samePageAcknowledged = incident.state === "acknowledged" && incident.generation === notification.generation + 1;
      if (!samePageAcknowledged) return null;
    }
    if (incident.state === state || incident.state === "resolved") return { id: incident.id, state: incident.state };

    const now = clock.now();
    const details = notification ? { source: "notification", userId: notification.userId } : {};
    const updated = await changeState(client, incident, state, now, state, details);
    const timeout = updated.policy_plan.acknowledgementTimeout;
    if (state === "acknowledged" && timeout !== null) {
      await scheduleAction(client, updated, { kind: "ack_expire", nextRunAt: new Date(now.getTime() + timeout * 1_000) });
    }
    return { id: updated.id, state: updated.state };
  });
}

export function escalateIncidentNow(pool: Pool, clock: Clock, organizationId: string, incidentId: string,
  notification: { generation: number; userId: string; source?: string }) {
  return transact(pool, async (client) => {
    const incident = await lockIncident(client, organizationId, incidentId);
    if (!incident || incident.state !== "triggered" || incident.generation !== notification.generation) return null;
    const now = clock.now();
    const { rowCount } = await client.query(`UPDATE pending_actions SET next_run_at = $4
      WHERE (organization_id, incident_id, generation) = ($1, $2, $3) AND kind = 'escalate'`,
    [organizationId, incidentId, incident.generation, now]);
    await appendEvent(client, incident, "escalation_requested", now, {
      source: notification.source ?? "voice", userId: notification.userId, accelerated: (rowCount ?? 0) > 0,
    });
    return { id: incident.id, accelerated: (rowCount ?? 0) > 0 };
  });
}

export async function ingestEvent(pool: Pool, clock: Clock, organizationId: string, serviceId: string, event: AlertEvent): Promise<IngestResult | null> {
  const receivedAt = clock.now();
  validateEventTime(event.occurredAt, receivedAt);
  return transact(pool, async (client) => {
    const { rows: [service] } = await client.query<{ policy_id: string }>(
      "SELECT policy_id FROM services WHERE (organization_id, id) = ($1, $2) FOR UPDATE", [organizationId, serviceId],
    );
    if (!service) return null;
    const { rows: [duplicate] } = await client.query<{ incident_id: string | null }>(
      "SELECT incident_id FROM alerts WHERE (organization_id, service_id, event_id) = ($1, $2, $3)",
      [organizationId, serviceId, event.eventId],
    );
    if (duplicate) return { disposition: "duplicate", incidentId: duplicate.incident_id };

    const stream = [organizationId, serviceId, event.dedupKey];
    const { rows: [latest] } = await client.query<{ occurred_at: Date; kind: AlertEvent["kind"] }>(`
      SELECT occurred_at, kind FROM alerts WHERE (organization_id, service_id, dedup_key) = ($1, $2, $3)
        AND occurred_at <= received_at + $4::integer * interval '1 second'
      ORDER BY occurred_at DESC, (kind = 'resolved') DESC LIMIT 1`, [...stream, maxClockSkewSeconds]);
    const sameTime = latest?.occurred_at.getTime() === event.occurredAt.getTime();
    const stale = latest && (event.occurredAt < latest.occurred_at || (sameTime && latest.kind === "resolved"));
    const now = clock.now();
    let incidentId: string | null = null;
    if (!stale) {
      const { rows: [open] } = await client.query<Incident>(`SELECT * FROM incidents
        WHERE (organization_id, service_id, dedup_key) = ($1, $2, $3) AND state <> 'resolved' FOR UPDATE`, stream);
      const details = { eventId: event.eventId };
      if (open) {
        incidentId = open.id;
        if (event.kind === "resolved") await changeState(client, open, "resolved", now, "resolved", details);
        else await appendEvent(client, open, "alert_attached", now, details);
      } else if (event.kind === "triggered" && !sameTime) {
        const plan = await readPolicy(client, organizationId, service.policy_id);
        const { rows: [incident] } = await client.query<Incident>(`INSERT INTO incidents
          (organization_id, service_id, dedup_key, policy_id, policy_plan, title, created_at, state)
          VALUES ($1, $2, $3, $4, $5, $6, $7, 'triggered') RETURNING *`, [...stream, service.policy_id, plan, event.title, now]);
        if (!incident) throw new Error("Incident creation returned no row");
        incidentId = incident.id;
        await appendEvent(client, incident, "triggered", now, details);
        await scheduleAction(client, incident, { kind: "escalate", nextRunAt: now });
      }
    }
    await client.query(`INSERT INTO alerts
      (organization_id, service_id, dedup_key, incident_id, event_id, title, kind, occurred_at, received_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, [...stream, incidentId, event.eventId, event.title, event.kind, event.occurredAt, receivedAt]);
    return { disposition: incidentId ? "processed" : "ignored", incidentId };
  });
}

export async function readIncident(pool: Pool, organizationId: string, incidentId: string, historyStart: Date | null = null) {
  const { rows: [incident] } = await pool.query<{
    id: string; state: State; title: string; serviceId: string; createdAt: Date;
    timeline: { id: string; kind: string; details: Record<string, unknown>; createdAt: string }[];
  }>(`SELECT i.id, i.state, i.title, i.service_id AS "serviceId", i.created_at AS "createdAt",
         (SELECT coalesce(jsonb_agg(jsonb_build_object('id', e.id::text, 'kind', e.kind,
               'details', e.details, 'createdAt', e.created_at) ORDER BY e.id), '[]'::jsonb)
          FROM incident_events e WHERE (e.organization_id, e.incident_id) = (i.organization_id, i.id)) AS timeline
      FROM incidents i WHERE (i.organization_id, i.id) = ($1, $2)
        AND ($3::timestamptz IS NULL OR i.state <> 'resolved' OR i.resolved_at >= $3)`, [organizationId, incidentId, historyStart]);
  return incident ?? null;
}

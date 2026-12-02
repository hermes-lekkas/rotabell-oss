// SPDX-License-Identifier: AGPL-3.0-only

import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { appendEvent } from "./incidents.js";
import type { Incident } from "./incidents.js";

export interface DeliveryMessage {
  organizationId: string;
  incidentId: string;
  generation: number;
  notificationId: string;
  userId: string;
  destination: string;
  title: string;
  serviceName: string;
  idempotencyKey: string;
  signal: AbortSignal;
}

export type DeliveryOutcome = { status: "sent"; receiptId?: string } | {
  status: "retryable" | "permanent" | "uncertain"; errorCode: string; retryAfterSeconds?: number;
};

export interface DeliveryChannel {
  /** Set to false if a repeated key cannot return an already accepted delivery. */
  readonly replaySafe?: boolean;
  send(message: DeliveryMessage): Promise<DeliveryOutcome>;
}

export type Channels = ReadonlyMap<string, DeliveryChannel>;

interface Delivery {
  user_id: string;
  contact_id: string | null;
  channel: string | null;
  destination: string | null;
  enabled: boolean | null;
  verified_at: Date | null;
  service_name: string;
  contact_index: number;
  contact_count: number;
  attempt_count: number;
  dispatch_id: string | null;
}

export interface DeliveryProgress { nextRunAt?: Date; dispatchId?: string; keep?: boolean }

async function send(delivery: Delivery, incident: Incident, notificationId: string, channel: DeliveryChannel | undefined): Promise<DeliveryOutcome> {
  const { contact_id, destination, enabled, verified_at } = delivery;
  if (!contact_id || !destination || !enabled) return { status: "permanent", errorCode: "contact_unavailable" };
  if ((delivery.channel === "sms" || delivery.channel === "voice") && !verified_at) {
    return { status: "permanent", errorCode: "phone_unverified" };
  }
  if (!channel) return { status: "permanent", errorCode: "channel_unavailable" };
  try {
    return await channel.send({
      organizationId: incident.organization_id, incidentId: incident.id, generation: incident.generation,
      notificationId, userId: delivery.user_id, title: incident.title, destination,
      serviceName: delivery.service_name, idempotencyKey: `${notificationId}:${contact_id}`,
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return { status: channel.replaySafe === false ? "uncertain" : "retryable", errorCode: "channel_error" };
  }
}

export async function deliver(client: PoolClient, incident: Incident, notificationId: string, channels: Channels,
  now: Date, authorizedDispatch?: string): Promise<DeliveryProgress | undefined> {
  const key = [incident.organization_id, notificationId];
  const { rows: [delivery] } = await client.query<Delivery>(`
    SELECT n.user_id, n.attempt_count, n.contact_index, n.dispatch_id, cardinality(n.contact_ids) AS contact_count,
      c.id AS contact_id, c.channel, c.destination, c.enabled, c.verified_at, s.name AS service_name
    FROM notifications n LEFT JOIN contact_methods c
      ON (c.organization_id, c.id, c.user_id) = (n.organization_id, n.contact_ids[n.contact_index + 1], n.user_id)
    JOIN services s ON (s.organization_id, s.id) = (n.organization_id, $4)
    WHERE (n.organization_id, n.id, n.incident_id) = ($1, $2, $3) AND n.status = 'pending'`,
  [...key, incident.id, incident.service_id]);
  if (!delivery) return;
  if (authorizedDispatch && delivery.dispatch_id !== authorizedDispatch) return { keep: true };

  const channel = channels.get(delivery.channel ?? "");
  if (!delivery.dispatch_id && delivery.enabled && channel?.replaySafe === false) {
    // Commit intent before side effects so a crash cannot replay an ambiguous send.
    const dispatchId = randomUUID();
    await client.query("UPDATE notifications SET dispatch_id = $3 WHERE (organization_id, id) = ($1, $2)", [...key, dispatchId]);
    return { dispatchId, nextRunAt: new Date(now.getTime() + 15_000) };
  }
  const outcome: DeliveryOutcome = delivery.dispatch_id && !authorizedDispatch
    ? { status: "uncertain", errorCode: "interrupted_dispatch" }
    : await send(delivery, incident, notificationId, channel);
  if (delivery.dispatch_id) {
    await client.query("UPDATE notifications SET dispatch_id = NULL WHERE (organization_id, id) = ($1, $2)", key);
  }
  const attempt = delivery.attempt_count + 1;
  const errorCode = outcome.status === "sent" ? null : outcome.errorCode;
  if (delivery.contact_id) {
    await client.query(`INSERT INTO delivery_attempts
      (organization_id, notification_id, contact_method_id, attempt_number, channel, outcome, error_code, attempted_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [...key, delivery.contact_id, attempt, delivery.channel, outcome.status, errorCode, now]);
  }
  const details = { notificationId, userId: delivery.user_id, channel: delivery.channel, errorCode };
  if (outcome.status === "sent") {
    await client.query("UPDATE notifications SET status = 'sent' WHERE (organization_id, id) = ($1, $2)", key);
    await appendEvent(client, incident, "notification_sent", now, { ...details, receiptId: outcome.receiptId });
    return;
  }

  await appendEvent(client, incident, "delivery_failed", now, { ...details, outcome: outcome.status, attempt });
  if (outcome.status === "retryable" && attempt < 3) {
    await client.query("UPDATE notifications SET attempt_count = $3 WHERE (organization_id, id) = ($1, $2)", [...key, attempt]);
    const wait = Math.max(2 ** (attempt - 1), Math.min(outcome.retryAfterSeconds ?? 0, 300));
    return { nextRunAt: new Date(now.getTime() + wait * 1_000) };
  }
  if (delivery.contact_index + 1 < delivery.contact_count) {
    await client.query("UPDATE notifications SET contact_index = contact_index + 1, attempt_count = 0 WHERE (organization_id, id) = ($1, $2)", key);
    return { nextRunAt: now };
  }
  await client.query("UPDATE notifications SET status = 'failed' WHERE (organization_id, id) = ($1, $2)", key);
}

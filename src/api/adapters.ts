// SPDX-License-Identifier: AGPL-3.0-only

import { createHash } from "node:crypto";
import { z } from "zod";
import type { AlertEvent } from "../engine/incidents.js";
import { alertPayload, timestamp } from "./http.js";

export const providers = z.enum(["generic", "alertmanager", "grafana", "uptime-kuma"]);
export type Provider = z.infer<typeof providers>;

const labels = z.record(z.string(), z.string());
const groupedAlerts = z.object({ alerts: z.array(z.object({
  status: z.enum(["firing", "resolved"]), labels, annotations: labels.optional(),
  fingerprint: z.string().max(200).optional(), startsAt: timestamp, endsAt: timestamp.optional(),
}).refine((alert) => alert.status === "firing" || !!alert.endsAt && alert.endsAt >= alert.startsAt,
{ path: ["endsAt"], message: "A resolved alert needs an end timestamp" })).max(500) });

const kumaPayload = z.object({
  monitor: z.object({ id: z.int().positive(), name: z.string().trim().min(1) }).nullish(),
  heartbeat: z.object({
    monitorID: z.int().positive().optional(), status: z.int().min(0).max(3),
    time: z.string().transform((value) => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(value)
      ? `${value.replace(" ", "T")}Z` : value).pipe(timestamp),
  }).nullish(),
});

function digest(parts: unknown[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export function normalize(provider: Provider, payload: unknown): AlertEvent[] {
  if (provider === "generic") return [alertPayload.parse(payload)];
  if (provider === "uptime-kuma") {
    const { heartbeat, monitor } = kumaPayload.parse(payload);
    if (!heartbeat || heartbeat.status > 1 || (!monitor && !heartbeat.monitorID)) return [];
    const dedupKey = `uptime-kuma:${monitor?.id ?? heartbeat.monitorID}`;
    const kind = heartbeat.status === 0 ? "triggered" : "resolved";
    return [{ eventId: digest([dedupKey, kind, heartbeat.time]), dedupKey, kind,
      title: (monitor?.name ?? "Uptime Kuma monitor").slice(0, 500), occurredAt: heartbeat.time }];
  }

  return groupedAlerts.parse(payload).alerts.map((alert) => {
    const kind = alert.status === "firing" ? "triggered" : "resolved";
    const occurredAt = kind === "resolved" ? alert.endsAt ?? alert.startsAt : alert.startsAt;
    const fingerprint = alert.fingerprint || digest(Object.keys(alert.labels).sort().map((key) => [key, alert.labels[key]]));
    const dedupKey = `${provider}:${fingerprint}`;
    const title = alert.annotations?.summary?.trim() || alert.labels.alertname?.trim() || "Monitoring alert";
    return { eventId: digest([dedupKey, kind, alert.startsAt, occurredAt]), dedupKey, kind, title: title.slice(0, 500), occurredAt };
  });
}

// SPDX-License-Identifier: AGPL-3.0-only

import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { ingestEvent, InvalidEventTime, validateEventTime } from "../engine/incidents.js";
import type { Clock } from "../engine/incidents.js";
import { normalize, providers } from "./adapters.js";
import type { Provider } from "./adapters.js";
import { insert, named } from "./configuration.js";

export const integrationInput = named.extend({ provider: providers.default("generic") });
const format = /^[A-Za-z0-9_-]{43}$/;
const hash = (key: string) => createHash("sha256").update(key).digest("hex");

export async function makeIntegration(pool: Pool, organizationId: string, serviceId: string, name: string, provider: Provider) {
  const key = randomBytes(32).toString("base64url");
  const { id } = await insert(pool, `INSERT INTO integration_keys (organization_id, service_id, name, key_hash, provider)
    VALUES ($1, $2, $3, $4, $5) RETURNING id`, [organizationId, serviceId, name, hash(key), provider]);
  return { id, key, path: `/api/v1/integrations/${key}/events` };
}

async function admit(pool: Pool, key: string, limit: number, credits: number, admittedWindow?: Date) {
  const { rows: [integration] } = await pool.query<{
    organization_id: string; service_id: string; provider: Provider; request_count: number; window_start: Date;
  }>(`WITH eligible AS (
      SELECT organization_id, id AS integration_key_id, service_id, provider
      FROM integration_keys WHERE key_hash = $1 AND revoked_at IS NULL
    ), hit AS (
      INSERT INTO integration_windows (organization_id, integration_key_id, window_start, request_count)
      SELECT organization_id, integration_key_id, date_trunc('minute', statement_timestamp()),
        least($2::integer, $3::integer - CASE WHEN date_trunc('minute', statement_timestamp()) = $4::timestamptz THEN 1 ELSE 0 END)
      FROM eligible
      ON CONFLICT (organization_id, integration_key_id) DO UPDATE SET
        request_count = CASE WHEN integration_windows.window_start >= excluded.window_start
          THEN least(integration_windows.request_count + excluded.request_count, $2) ELSE excluded.request_count END,
        window_start = greatest(integration_windows.window_start, excluded.window_start)
      RETURNING organization_id, integration_key_id, request_count, window_start
    ) SELECT eligible.organization_id, eligible.service_id, eligible.provider, hit.request_count, hit.window_start
        FROM eligible JOIN hit USING (organization_id, integration_key_id)`, [hash(key), limit + 1, credits, admittedWindow ?? null]);
  return integration;
}

export function registerIngest(app: FastifyInstance, pool: Pool, clock: Clock, limit: number) {
  const admissions = new WeakMap<FastifyRequest, NonNullable<Awaited<ReturnType<typeof admit>>>>();
  const unauthorized = { error: "Invalid integration key" };
  const rateLimited = { error: "Integration rate limit exceeded" };
  app.post<{ Params: { key: string } }>("/api/v1/integrations/:key/events", {
    bodyLimit: 256 * 1024,
    errorHandler(error, request, reply) {
      if (error instanceof z.ZodError) return reply.code(400).send({ error: "Invalid integration event" });
      if (error instanceof InvalidEventTime) return reply.code(400).send({ error: error.message });
      const { code, statusCode } = error as { code?: string; statusCode?: number };
      if (statusCode && statusCode < 500) return reply.code(statusCode).send({ error: "Invalid integration request" });
      request.log.error({ code }, "Webhook processing failed");
      return reply.code(500).send({ error: "Webhook processing failed" });
    },
    async onRequest(request, reply) {
      reply.header("cache-control", "no-store");
      const { key } = request.params;
      const integration = format.test(key) ? await admit(pool, key, limit, 1) : null;
      if (!integration) return reply.code(401).send(unauthorized);
      if (integration.request_count > limit) return reply.header("retry-after", "60").code(429).send(rateLimited);
      admissions.set(request, integration);
    },
  }, async (request, reply) => {
    const integration = admissions.get(request);
    if (!integration) return reply.code(401).send(unauthorized);
    const events = normalize(integration.provider, request.body);
    const receivedAt = clock.now();
    for (const event of events) validateEventTime(event.occurredAt, receivedAt);
    const credits = Math.ceil(events.length / 10);
    if (credits > 1) {
      const admission = await admit(pool, request.params.key, limit, credits, integration.window_start);
      if (!admission) return reply.code(401).send(unauthorized);
      if (admission.request_count > limit) return reply.header("retry-after", "60").code(429).send(rateLimited);
    }
    const results = [];
    for (const event of events) results.push(await ingestEvent(pool, clock, integration.organization_id, integration.service_id, event));
    return reply.code(202).send({ events: results });
  });
}

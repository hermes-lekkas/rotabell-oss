// SPDX-License-Identifier: AGPL-3.0-only

import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { ingestEvent, InvalidEventTime, readIncident, setIncidentState } from "../engine/incidents.js";
import type { Clock } from "../engine/incidents.js";
import { notificationLog } from "../engine/notification-log.js";
import { readOnCall } from "../engine/recipients.js";
import { createWithinPlan, historyStart, PlanLimitReached, readPlan } from "../hosting/plans.js";
import type { BillingProvider } from "../hosting/polar.js";
import { registerBilling } from "./billing.js";
import { registerPhoneRoutes } from "./phone.js";
import type { TwilioConfig } from "../channels/twilio.js";
import { contactInput, savePolicy, saveSchedule, createUser, insert, named, overrideInput, policyInput, scheduleInput, serviceInput, userInput } from "./configuration.js";
import { readDashboard } from "./dashboard.js";
import type { BrowserOptions } from "./dashboard.js";
import { alertPayload, bearerCheck, identifier } from "./http.js";
import { integrationInput, makeIntegration } from "./ingress.js";
import { readSession, validCsrf } from "./sessions.js";
import { registerTelegramLink } from "./telegram-link.js";

interface Params {
  organizationId: string; teamId: string; userId: string; scheduleId: string; serviceId: string; incidentId: string; keyId: string;
  policyId: string; overrideId: string; contactId: string;
}
const organizations = "/organizations";
const org = `${organizations}/:organizationId`;
const team = `${org}/teams/:teamId`;
const incident = `${org}/incidents/:incidentId`;
const integrations = `${org}/services/:serviceId/integrations`;
const contacts = `${org}/users/:userId/contacts`;
const notFound = { error: "Resource not found" };

export async function registerControl(app: FastifyInstance, options: {
  pool: Pool; clock: Clock; token?: string; browser: BrowserOptions; telegramBotToken?: string; hosted?: boolean; billing?: BillingProvider;
  billingPool?: Pool; twilio?: TwilioConfig; sendPhoneOtp?: (phone: string, code: string) => Promise<boolean>; phoneDailyLimit?: number;
}) {
  const { pool, clock, token, hosted } = options;
  const planFor = (id: string) => hosted ? readPlan(pool, id) : null;
  const historyFor = async (id: string) => historyStart(await planFor(id), clock.now());
  const validBearer = token ? bearerCheck(token) : () => false;
  app.addHook("onRequest", async (request, reply) => {
    reply.header("cache-control", "no-store");
    if (validBearer(request.headers.authorization)) return;
    const session = await readSession(pool, clock, request);
    if (!session) return reply.header("www-authenticate", "Bearer").code(401).send({ error: "Unauthorized" });
    if ((request.params as Partial<Params> | undefined)?.organizationId !== session.organizationId) {
      return reply.code(403).send({ error: "Access denied" });
    }
    if (request.method === "GET" || request.method === "HEAD") return;
    if (!validCsrf(request, session)) return reply.code(403).send({ error: "The session token for this action is invalid" });
    const route = request.routeOptions.url ?? "";
    const incidentAction = request.method === "POST" && /\/incidents\/:incidentId\/(acknowledge|resolve)$/.test(route);
    const ownContact = /\/users\/:userId\/(contacts(?:\/:contactId)?|phone\/verify\/(start|confirm))$/.test(route)
      && (request.params as Partial<Params>).userId === session.userId;
    if (session.role !== "admin" && !incidentAction && !ownContact) return reply.code(403).send({ error: "An organization admin must make this change" });
  });
  app.addHook("preValidation", async (request, reply) => {
    if (Object.values(request.params ?? {}).some((value) => !identifier.safeParse(value).success)) {
      return reply.code(400).send({ error: "A path identifier is invalid" });
    }
  });
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof z.ZodError) {
      return reply.code(400).send({ error: "Invalid request", fields: error.issues.map((issue) => issue.path.join(".")) });
    }
    if (error instanceof InvalidEventTime) return reply.code(400).send({ error: error.message });
    if (error instanceof PlanLimitReached) return reply.code(409).send({ error: error.message });
    const { code, statusCode } = error as { code?: string; statusCode?: number };
    if (code === "23503") return reply.code(400).send({ error: "A referenced resource does not exist in this organization" });
    if (code === "23505") return reply.code(409).send({ error: "The resource already exists" });
    if (statusCode && statusCode < 500) return reply.code(statusCode).send({ error: "Invalid request" });
    request.log.error({ code }, "Control API request failed");
    return reply.code(500).send({ error: "Control API request failed" });
  });

  function write<T>(method: "POST" | "PUT", path: string, schema: z.ZodType<T>, save: (params: Params, data: T) => Promise<{ id: string } | null>) {
    app.route<{ Params: Params }>({ method, url: path, handler: async ({ body, params }, reply) => {
      const saved = await save(params, schema.parse(body));
      return saved ? reply.code(method === "POST" ? 201 : 200).send(saved) : reply.code(404).send(notFound);
    } });
  }
  function create<T>(path: string, schema: z.ZodType<T>, save: (params: Params, data: T) => Promise<{ id: string } | null>) {
    write("POST", path, schema, save);
  }

  app.get<{ Params: Params }>(`${org}/dashboard`, async ({ params }, reply) => {
    const data = await readDashboard(pool, params.organizationId, clock.now(), options.browser, await planFor(params.organizationId));
    return data.organization ? data : reply.code(404).send(notFound);
  });
  if (options.telegramBotToken) registerTelegramLink(app, pool, clock, `${contacts}/telegram-link`, options.telegramBotToken);
  if (hosted && options.billing) registerBilling(app, options.billingPool ?? pool, clock, `${org}/billing`, options.billing);
  registerPhoneRoutes(app, { pool, clock, orgPath: org, hosted, twilio: options.twilio, sendOtp: options.sendPhoneOtp, dailyLimit: options.phoneDailyLimit });

  create(organizations, named, (_, data) => insert(pool, "INSERT INTO organizations (name) VALUES ($1) RETURNING id", [data.name]));
  create(`${org}/teams`, named, ({ organizationId }, data) => insert(pool,
    "INSERT INTO teams (organization_id, name) VALUES ($1, $2) RETURNING id", [organizationId, data.name]));
  create(`${org}/users`, userInput, ({ organizationId }, data) => createWithinPlan(pool, hosted, organizationId, "users",
    (connection) => createUser(connection, organizationId, data)));
  app.post<{ Params: Params }>(`${contacts}`, async ({ body, params }, reply) => {
    const data = contactInput.parse(body);
    if (data.channel === "sms" || data.channel === "voice") {
      return reply.code(400).send({ error: "Verify your phone number to add SMS or voice contacts" });
    }
    const saved = await insert(pool, `INSERT INTO contact_methods
      (organization_id, user_id, channel, destination, priority) VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (organization_id, user_id, channel, destination) DO UPDATE SET enabled = true, priority = excluded.priority RETURNING id`,
    [params.organizationId, params.userId, data.channel, data.destination, data.priority]);
    return reply.code(201).send(saved);
  });
  write("PUT", `${contacts}/:contactId`, z.object({ enabled: z.boolean(), priority: contactInput.shape.priority }), async (params, data) => {
    const { rows } = await pool.query<{ id: string }>(`UPDATE contact_methods SET enabled = $4, priority = $5
      WHERE (organization_id, user_id, id) = ($1, $2, $3) RETURNING id`, [params.organizationId, params.userId, params.contactId, data.enabled, data.priority]);
    return rows[0] ?? null;
  });
  create(`${team}/schedules`, scheduleInput, ({ organizationId, teamId }, data) => saveSchedule(pool, organizationId, teamId, data));
  write("PUT", `${team}/schedules/:scheduleId`, scheduleInput, ({ organizationId, teamId, scheduleId }, data) => saveSchedule(pool, organizationId, teamId, data, scheduleId));
  create(`${org}/schedules/:scheduleId/overrides`, overrideInput, ({ organizationId, scheduleId }, data) => insert(pool,
    `INSERT INTO schedule_overrides (organization_id, schedule_id, user_id, starts_at, ends_at, created_at)
      VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [organizationId, scheduleId, data.userId, data.start, data.end, clock.now()]));
  app.delete<{ Params: Params }>(`${org}/schedules/:scheduleId/overrides/:overrideId`, async ({ params }, reply) => {
    const result = await pool.query("DELETE FROM schedule_overrides WHERE (organization_id, schedule_id, id) = ($1, $2, $3)",
      [params.organizationId, params.scheduleId, params.overrideId]);
    return result.rowCount ? reply.code(204).send() : reply.code(404).send(notFound);
  });
  create(`${team}/policies`, policyInput, ({ organizationId, teamId }, data) => savePolicy(pool, organizationId, teamId, data));
  write("PUT", `${team}/policies/:policyId`, policyInput, ({ organizationId, teamId, policyId }, data) => savePolicy(pool, organizationId, teamId, data, policyId));
  create(`${team}/services`, serviceInput, ({ organizationId, teamId }, data) => createWithinPlan(pool, hosted, organizationId, "services",
    (connection) => insert(connection, `INSERT INTO services (organization_id, team_id, policy_id, name)
      VALUES ($1, $2, $3, $4) RETURNING id`, [organizationId, teamId, data.policyId, data.name])));
  write("PUT", `${team}/services/:serviceId`, serviceInput, async (params, data) => {
    const { rows } = await pool.query<{ id: string }>(`UPDATE services SET name = $4, policy_id = $5
      WHERE (organization_id, team_id, id) = ($1, $2, $3) RETURNING id`, [params.organizationId, params.teamId, params.serviceId, data.name, data.policyId]);
    return rows[0] ?? null;
  });

  app.post<{ Params: Params }>(integrations, async ({ body, params }, reply) => {
    const { name, provider } = integrationInput.parse(body);
    const result = await makeIntegration(pool, params.organizationId, params.serviceId, name, provider);
    return reply.header("cache-control", "no-store").code(201).send(result);
  });
  app.delete<{ Params: Params }>(`${integrations}/:keyId`, async ({ params }, reply) => {
    const result = await pool.query(`UPDATE integration_keys SET revoked_at = coalesce(revoked_at, $4)
      WHERE (organization_id, service_id, id) = ($1, $2, $3)`, [params.organizationId, params.serviceId, params.keyId, clock.now()]);
    return result.rowCount ? reply.code(204).send() : reply.code(404).send(notFound);
  });

  app.get<{ Params: Params }>(`${org}/schedules/:scheduleId/on-call`, async ({ params }, reply) => {
    const userIds = await readOnCall(pool, params.organizationId, params.scheduleId, clock.now());
    return userIds ? { userIds } : reply.code(404).send(notFound);
  });
  app.post<{ Params: Params }>(`${org}/services/:serviceId/events`, async ({ params, body }, reply) => {
    const result = await ingestEvent(pool, clock, params.organizationId, params.serviceId, alertPayload.parse(body));
    return result ?? reply.code(404).send(notFound);
  });
  app.get<{ Params: Params }>(incident, async ({ params }, reply) => {
    return (await readIncident(pool, params.organizationId, params.incidentId, await historyFor(params.organizationId))) ?? reply.code(404).send(notFound);
  });
  app.get<{ Params: Params }>(`${incident}/notifications`, async ({ params }, reply) => {
    return (await notificationLog(pool, params.organizationId, params.incidentId, await historyFor(params.organizationId))) ?? reply.code(404).send(notFound);
  });
  for (const [action, state] of [["acknowledge", "acknowledged"], ["resolve", "resolved"]] as const) {
    app.post<{ Params: Params }>(`${incident}/${action}`, async ({ params }, reply) => {
      return (await setIncidentState(pool, clock, params.organizationId, params.incidentId, state, undefined, await historyFor(params.organizationId)))
        ?? reply.code(404).send(notFound);
    });
  }
}

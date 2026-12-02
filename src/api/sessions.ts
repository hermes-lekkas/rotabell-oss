// SPDX-License-Identifier: AGPL-3.0-only

import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { transact } from "../db/transaction.js";
import type { Clock } from "../engine/incidents.js";
import { insert, named } from "./configuration.js";
import { bearerCheck, identifier, isLoopbackHost } from "./http.js";
import { hashPassword, passwordInput, verifyPassword } from "./password.js";
import { consumeSignup, requestSignup, signupEmail, signupToken } from "./signup.js";
import type { SignupMailer } from "./signup.js";

const cookieName = "rotabell_session";
const csrfName = "x-rotabell-csrf";
const duration = 7 * 24 * 60 * 60;
const credentials = z.object({ email: signupEmail, password: passwordInput });
const login = credentials.extend({ organizationId: identifier.optional() });
const workspace = z.object({ organizationName: named.shape.name, teamName: named.shape.name, displayName: named.shape.name, password: passwordInput });
const setup = workspace.extend({ email: signupEmail, setupToken: z.string().max(512).optional() });
const verifySignup = workspace.extend({ token: signupToken });
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const randomToken = () => randomBytes(32).toString("base64url");

interface BrowserUser { userId: string; organizationId: string; displayName: string; email: string; role: "admin" | "member" }
export interface BrowserSession extends BrowserUser { csrf: string }
const userFields = `u.id AS "userId", u.organization_id AS "organizationId", u.display_name AS "displayName", u.email, u.role`;

export async function readSession(pool: Pool, clock: Clock, request: FastifyRequest) {
  const token = request.cookies?.[cookieName];
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const { rows: [session] } = await pool.query<BrowserSession>(`SELECT ${userFields}, s.csrf FROM sessions s
    JOIN users u ON (u.organization_id, u.id) = (s.organization_id, s.user_id)
    WHERE s.token_hash = $1 AND s.expires_at > $2`, [digest(token), clock.now()]);
  return session ?? null;
}

export function validCsrf(request: FastifyRequest, session: BrowserSession) {
  return request.headers[csrfName] === session.csrf;
}

async function needsSetup(pool: Pool) {
  const { rows } = await pool.query<{ needed: boolean }>("SELECT NOT EXISTS(SELECT 1 FROM organizations) AS needed");
  return rows[0]?.needed ?? false;
}

async function createWorkspace(client: PoolClient, data: z.infer<typeof workspace>, email: string, passwordHash: string): Promise<BrowserUser> {
  const { id: organizationId } = await insert(client, "INSERT INTO organizations (name) VALUES ($1) RETURNING id", [data.organizationName]);
  const { id: teamId } = await insert(client, "INSERT INTO teams (organization_id, name) VALUES ($1, $2) RETURNING id", [organizationId, data.teamName]);
  const { id: userId } = await insert(client, `INSERT INTO users (organization_id, email, display_name, password_hash, role)
    VALUES ($1, $2, $3, $4, 'admin') RETURNING id`, [organizationId, email, data.displayName, passwordHash]);
  await client.query("INSERT INTO team_members VALUES ($1, $2, $3)", [organizationId, teamId, userId]);
  return { organizationId, userId, email, displayName: data.displayName, role: "admin" };
}

async function beginSession(pool: Pool, clock: Clock, user: BrowserUser, request: FastifyRequest, reply: FastifyReply, secure: boolean) {
  const token = randomToken();
  const csrf = randomToken();
  const now = clock.now();
  await transact(pool, async (client) => {
    const previous = request.cookies?.[cookieName];
    if (previous) await client.query("DELETE FROM sessions WHERE token_hash = $1", [digest(previous)]);
    await client.query(`INSERT INTO sessions (organization_id, token_hash, user_id, csrf, expires_at) VALUES ($1, $2, $3, $4, $5)`,
      [user.organizationId, digest(token), user.userId, csrf, new Date(now.getTime() + duration * 1_000)]);
  });
  reply.setCookie(cookieName, token, { httpOnly: true, secure: secure || request.protocol === "https", sameSite: "strict", path: "/", maxAge: duration });
  return { session: { ...user, csrf } };
}

export async function registerSessions(app: FastifyInstance, options: {
  pool: Pool; clock: Clock; publicOrigin?: string; setupToken?: string; requiresSetupToken?: boolean;
  hosted?: boolean; signupMailer?: SignupMailer; signupLimit?: number;
}) {
  const { pool, clock, publicOrigin, setupToken, hosted, signupMailer, signupLimit = 45 } = options;
  const secure = publicOrigin?.startsWith("https:") ?? false;
  const host = publicOrigin ? URL.parse(publicOrigin)?.hostname : undefined;
  const externalSetup = !!setupToken || !!options.requiresSetupToken || (!!host && !isLoopbackHost(host));
  const setupTokenRequired = (request: FastifyRequest) => externalSetup || !isLoopbackHost(request.hostname);
  const validSetup = setupToken ? bearerCheck(setupToken) : () => false;
  app.addHook("onRequest", async (request, reply) => {
    reply.header("cache-control", "no-store");
    if (request.method !== "GET" && request.headers.origin
      && request.headers.origin !== (publicOrigin ?? `${request.protocol}://${request.host}`)) {
      return reply.code(403).send({ error: "The request origin does not match Rotabell" });
    }
  });
  app.get("/session", async (request) => ({ session: await readSession(pool, clock, request), needsSetup: !hosted && await needsSetup(pool),
    setupTokenRequired: !hosted && setupTokenRequired(request), signupAvailable: !!(hosted && signupMailer && publicOrigin) }));
  if (!hosted) app.post("/setup", { bodyLimit: 8192 }, async (request, reply) => {
    const parsed = setup.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Enter an organization, team, name, email and a password of at least 12 characters" });
    if (!await needsSetup(pool)) return reply.code(409).send({ error: "Rotabell is already configured" });
    if (setupTokenRequired(request) && !validSetup(`Bearer ${parsed.data.setupToken ?? ""}`)) {
      return reply.code(403).send({ error: "Enter the setup token configured in ROTABELL_SETUP_TOKEN" });
    }
    const data = parsed.data;
    const password = await hashPassword(data.password);
    const user = await transact(pool, async (client) => {
      await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [0x524f5442]);
      if ((await client.query("SELECT id FROM organizations LIMIT 1")).rowCount) return null;
      return createWorkspace(client, data, data.email, password);
    });
    if (!user) return reply.code(409).send({ error: "Rotabell is already configured" });
    return reply.code(201).send(await beginSession(pool, clock, user, request, reply, secure));
  });
  if (hosted && signupMailer && publicOrigin) {
    app.post("/signup", { bodyLimit: 8192 }, async (request, reply) => {
      const parsed = z.object({ email: signupEmail }).safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ error: "Enter a valid email address" });
      const token = await requestSignup(pool, parsed.data.email, request.ip, clock.now(), signupLimit);
      if (!token) return reply.header("retry-after", "1800").code(429).send({ error: "Too many verification requests. Try again later." });
      try {
        const url = new URL("/", publicOrigin);
        url.hash = `verify-email=${token}`;
        await signupMailer(parsed.data.email, url.href);
      } catch {
        request.log.warn("Signup verification email delivery failed");
        return reply.code(503).send({ error: "Verification email is temporarily unavailable" });
      }
      return reply.code(202).send({ status: "verification_sent" });
    });
    app.post("/signup/verify", { bodyLimit: 8192 }, async (request, reply) => {
      const parsed = verifySignup.safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ error: "Enter a workspace, team, name and a password of at least 12 characters" });
      const data = parsed.data;
      const user = await transact(pool, async (client) => {
        const email = await consumeSignup(client, data.token, clock.now());
        return email ? createWorkspace(client, data, email, await hashPassword(data.password)) : null;
      });
      if (!user) return reply.code(403).send({ error: "This verification link has expired or was already used" });
      return reply.code(201).send(await beginSession(pool, clock, user, request, reply, secure));
    });
  }
  app.post("/session", { bodyLimit: 8192 }, async (request, reply) => {
    const parsed = login.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Check your email, password and workspace ID" });
    const key = digest(request.ip);
    const { rows: [attempt] } = await pool.query<{ request_count: number }>(`INSERT INTO sign_in_windows (key_hash, window_start, request_count)
      VALUES ($1, date_trunc('minute', statement_timestamp()), 1) ON CONFLICT (key_hash) DO UPDATE SET
      request_count = CASE WHEN sign_in_windows.window_start >= excluded.window_start
        THEN least(sign_in_windows.request_count + 1, 11) ELSE 1 END,
      window_start = greatest(sign_in_windows.window_start, excluded.window_start) RETURNING request_count`, [key]);
    if (attempt && attempt.request_count > 10) return reply.header("retry-after", "60").code(429).send({ error: "Try signing in again in a minute" });

    const { rows } = await pool.query<BrowserUser & { password_hash: string }>(`SELECT ${userFields}, u.password_hash FROM users u
      WHERE u.email = $1 AND u.password_hash IS NOT NULL AND ($2::uuid IS NULL OR u.organization_id = $2) LIMIT 2`,
    [parsed.data.email, parsed.data.organizationId ?? null]);
    const candidate = rows.length === 1 ? rows[0] : undefined;
    if (!await verifyPassword(parsed.data.password, candidate?.password_hash) || !candidate) {
      return reply.code(401).send({ error: "Check your credentials or use your workspace sign-in link" });
    }
    const { password_hash: _stored, ...user } = candidate;
    return beginSession(pool, clock, user, request, reply, secure);
  });
  app.delete("/session", async (request, reply) => {
    const session = await readSession(pool, clock, request);
    if (session && !validCsrf(request, session)) return reply.code(403).send({ error: "The session token for this action is invalid" });
    const token = request.cookies?.[cookieName];
    if (token) await pool.query("DELETE FROM sessions WHERE token_hash = $1", [digest(token)]);
    return reply.clearCookie(cookieName, { path: "/", secure: secure || request.protocol === "https", sameSite: "strict", httpOnly: true }).code(204).send();
  });
}

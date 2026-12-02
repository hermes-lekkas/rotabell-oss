// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { installEngine } from "../../src/api/runtime.js";
import { buildApp } from "../../src/app.js";
import { freshDatabase, insertId, TestClock } from "../support/database.js";

test("first-run setup is race safe, sessions protect writes, and logout revokes access", async (context) => {
  const pool = await freshDatabase(context);
  const clock = new TestClock();
  const setupToken = randomBytes(32).toString("base64url");
  const app = buildApp(() => pool.query("SELECT 1"));
  installEngine(app, { pool, clock, publicOrigin: "https://rotabell.example", setupToken });
  context.after(() => app.close());

  const initial = await app.inject("/api/v1/session");
  assert.equal(initial.json().needsSetup, true);
  assert.equal(initial.json().setupTokenRequired, true);
  const password = randomBytes(24).toString("base64url");
  const payload = { organizationName: "Operations", teamName: "On call", displayName: "Owner", email: "owner@example.test", password };
  const setup = (token?: string) => app.inject({ method: "POST", url: "/api/v1/setup", headers: { origin: "https://rotabell.example" },
    payload: { ...payload, setupToken: token } });
  assert.equal((await setup()).statusCode, 403);
  const responses = await Promise.all([setup(setupToken), setup(setupToken)]);
  assert.deepEqual(responses.map(({ statusCode }) => statusCode).sort(), [201, 409]);
  const established = responses.find(({ statusCode }) => statusCode === 201);
  assert.ok(established);
  const { session } = established.json<{ session: { organizationId: string; csrf: string } }>();
  assert.match(String(established.headers["set-cookie"]), /HttpOnly/);
  assert.match(String(established.headers["set-cookie"]), /Secure/);
  assert.match(String(established.headers["set-cookie"]), /SameSite=Strict/);
  const cookie = String(established.headers["set-cookie"]).split(";")[0];
  const stored = await pool.query<{ password_hash: string }>("SELECT password_hash FROM users");
  assert.notEqual(stored.rows[0]?.password_hash, password);
  assert.match(stored.rows[0]?.password_hash ?? "", /^scrypt\$/);
  assert.equal((await pool.query("SELECT id FROM organizations")).rowCount, 1);

  const prefix = "/api/v1/admin/organizations/";
  const create = (organizationId: string, extra: Record<string, string> = {}) => app.inject({
    method: "POST", url: `${prefix}${organizationId}/teams`, headers: { cookie, ...extra }, payload: { name: "Night shift" },
  });
  assert.equal((await create(session.organizationId)).statusCode, 403);
  assert.equal((await create(randomUUID(), { "x-rotabell-csrf": session.csrf })).statusCode, 403);
  assert.equal((await create(session.organizationId, { "x-rotabell-csrf": session.csrf })).statusCode, 201);
  assert.equal((await app.inject({ method: "DELETE", url: "/api/v1/session", headers: { cookie, "x-rotabell-csrf": session.csrf } })).statusCode, 204);
  assert.equal((await create(session.organizationId, { "x-rotabell-csrf": session.csrf })).statusCode, 401);
  assert.equal((await app.inject({ method: "POST", url: "/api/v1/session", payload: { email: payload.email, password },
    headers: { origin: "https://unrelated.example" } })).statusCode, 403);
  const signedIn = await app.inject({ method: "POST", url: "/api/v1/session", payload: { email: payload.email, password } });
  assert.equal(signedIn.statusCode, 200);
  assert.notEqual(String(signedIn.headers["set-cookie"]).split(";")[0], cookie);
});

test("loopback setup stays available and an external bind or public host requires a setup secret", async (context) => {
  const pool = await freshDatabase(context);
  const clock = new TestClock();
  const local = buildApp(() => pool.query("SELECT 1"));
  const external = buildApp(() => pool.query("SELECT 1"));
  installEngine(local, { pool, clock });
  installEngine(external, { pool, clock, requiresSetupToken: true });
  context.after(() => Promise.all([local.close(), external.close()]));
  const payload = { organizationName: "Operations", teamName: "On call", displayName: "Owner", email: "owner@example.test",
    password: randomBytes(24).toString("base64url") };
  const setup = (app: typeof local, host: string) => app.inject({ method: "POST", url: "/api/v1/setup", headers: { host }, payload });
  assert.equal((await local.inject({ url: "/api/v1/session", headers: { host: "rotabell.example" } })).json().setupTokenRequired, true);
  assert.equal((await setup(local, "rotabell.example")).statusCode, 403);
  assert.equal((await setup(external, "127.0.0.1:3000")).statusCode, 403);
  assert.equal((await setup(local, "127.0.0.1:3000")).statusCode, 201);
});

test("workspace sign-in resolves a shared email and only a trusted proxy supplies the rate-limit address", async (context) => {
  const pool = await freshDatabase(context);
  const clock = new TestClock();
  const app = buildApp(() => pool.query("SELECT 1"), false, ["192.0.2.1"]);
  const token = randomBytes(32).toString("base64url");
  installEngine(app, { pool, clock, setupToken: token });
  context.after(() => app.close());

  const email = "owner@example.test";
  const password = randomBytes(24).toString("base64url");
  const owner = await app.inject({ method: "POST", url: "/api/v1/setup",
    payload: { organizationName: "Operations", teamName: "On call", displayName: "Owner", email, password, setupToken: token } });
  assert.equal(owner.statusCode, 201);
  const { organizationId } = owner.json().session;
  const other = await insertId(pool, "INSERT INTO organizations (name) VALUES ('Other') RETURNING id");
  await pool.query(`INSERT INTO users (organization_id, email, display_name, password_hash)
    SELECT $1, email, 'Other owner', password_hash FROM users WHERE organization_id = $2`, [other, organizationId]);

  const signIn = (remoteAddress: string, workspace?: string) => app.inject({ method: "POST", url: "/api/v1/session",
    remoteAddress, headers: { "x-forwarded-for": "198.51.100.2" }, payload: { email, password, organizationId: workspace } });
  assert.equal((await signIn("192.0.2.1")).statusCode, 401);
  const selected = await signIn("192.0.2.2", organizationId);
  assert.equal(selected.statusCode, 200);
  assert.equal(selected.json().session.organizationId, organizationId);
  const budgets = await pool.query<{ key_hash: string; request_count: number }>("SELECT key_hash, request_count FROM sign_in_windows");
  const expected = ["198.51.100.2", "192.0.2.2"].map((ip) => createHash("sha256").update(ip).digest("hex"));
  assert.deepEqual(new Set(budgets.rows.map((row) => row.key_hash)), new Set(expected));
  assert.ok(budgets.rows.every((row) => row.request_count === 1));
});

// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { test } from "node:test";
import { installEngine } from "../../src/api/runtime.js";
import { buildApp } from "../../src/app.js";
import { freshDatabase, TestClock } from "../support/database.js";

test("hosted signup verifies the email once and requires the owner to set the workspace password", async (context) => {
  const pool = await freshDatabase(context);
  const clock = new TestClock();
  const app = buildApp(() => pool.query("SELECT 1"));
  const publicOrigin = "https://rotabell.example";
  const adminToken = randomBytes(32).toString("base64url");
  const deliveries: { email: string; url: string }[] = [];
  installEngine(app, { pool, clock, publicOrigin, adminToken, hosted: true,
    signupMailer: async (email, url) => { deliveries.push({ email, url }); } });
  context.after(() => app.close());

  const before = await app.inject("/api/v1/session");
  assert.equal(before.json().needsSetup, false);
  assert.equal(before.json().signupAvailable, true);
  const headers = { origin: publicOrigin };
  const workspace = { organizationName: "Operations", teamName: "First team", displayName: "Owner", password: randomBytes(24).toString("base64url") };
  const register = (email: string) => app.inject({ method: "POST", url: "/api/v1/signup", headers, payload: { email } });
  assert.equal((await app.inject({ method: "POST", url: "/api/v1/setup", headers, payload: { ...workspace, email: "owner@example.test" } })).statusCode, 404);
  assert.equal((await app.inject({ method: "POST", url: "/api/v1/admin/organizations", headers: { authorization: `Bearer ${adminToken}` },
    payload: { name: "Blocked" } })).statusCode, 401);
  assert.equal((await app.inject({ method: "POST", url: "/api/v1/signup", headers: { origin: "https://outside.example" },
    payload: { email: "owner@example.test" } })).statusCode, 403);
  assert.equal((await register("OWNER@example.test")).statusCode, 202);
  assert.equal((await pool.query("SELECT id FROM organizations")).rowCount, 0);
  assert.equal(deliveries[0]?.email, "owner@example.test");
  const link = new URL(deliveries[0]?.url ?? "");
  assert.equal(link.origin, publicOrigin);
  assert.equal(link.search, "");
  const token = new URLSearchParams(link.hash.slice(1)).get("verify-email");
  assert.ok(token);
  const stored = await pool.query<{ token_hash: string }>("SELECT token_hash FROM signup_tokens");
  assert.equal(stored.rows[0]?.token_hash, createHash("sha256").update(token).digest("hex"));

  const confirm = (token: string) => app.inject({ method: "POST", url: "/api/v1/signup/verify", headers, payload: { ...workspace, token } });
  const attempted = await Promise.all([confirm(token), confirm(token)]);
  assert.deepEqual(attempted.map(({ statusCode }) => statusCode).sort(), [201, 403]);
  const result = attempted.find(({ statusCode }) => statusCode === 201);
  assert.ok(result);
  assert.match(String(result.headers["set-cookie"]), /Secure/);
  const { session } = result.json();
  assert.equal(session.role, "admin");
  assert.equal(session.email, "owner@example.test");
  assert.equal((await pool.query("SELECT id FROM organizations")).rowCount, 1);
  const createdTeam = await pool.query<{ name: string }>("SELECT name FROM teams WHERE organization_id = $1", [session.organizationId]);
  assert.equal(createdTeam.rows[0]?.name, workspace.teamName);

  assert.equal((await register("owner@example.test")).statusCode, 202);
  assert.equal((await register("owner@example.test")).statusCode, 202);
  assert.equal((await register("owner@example.test")).statusCode, 429);
  const another = new URL(deliveries[2]?.url ?? "");
  const expired = new URLSearchParams(another.hash.slice(1)).get("verify-email");
  assert.ok(expired);
  clock.advance(1800);
  assert.equal((await confirm(expired)).statusCode, 403);
  assert.equal((await register("owner@example.test")).statusCode, 202);
});

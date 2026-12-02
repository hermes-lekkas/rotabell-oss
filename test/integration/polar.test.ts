// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { hashPassword } from "../../src/api/password.js";
import { installEngine } from "../../src/api/runtime.js";
import { buildApp } from "../../src/app.js";
import type { BillingProvider, Checkout } from "../../src/hosting/polar.js";
import { freshDatabase, insertId, TestClock } from "../support/database.js";

test("Polar billing scopes checkout and reconciles each signed event at most once", async (context) => {
  const pool = await freshDatabase(context);
  const clock = new TestClock();
  const organizationId = await insertId(pool, "INSERT INTO organizations (name) VALUES ('Billing test') RETURNING id");
  const other = await insertId(pool, "INSERT INTO organizations (name) VALUES ('Other') RETURNING id");
  const password = randomBytes(24).toString("base64url");
  const email = "buyer@example.test";
  await pool.query(`INSERT INTO users (organization_id, email, display_name, password_hash, role)
    VALUES ($1, $2, 'Buyer', $3, 'admin')`, [organizationId, email, await hashPassword(password)]);
  const products = { team: { month: randomUUID(), year: randomUUID() }, pro: { month: randomUUID(), year: randomUUID() } };
  let active: string[] = [];
  let unavailable = false;
  let activeReads = 0;
  let checkout: Checkout | null = null;
  let checkouts = 0;
  const billing: BillingProvider = {
    products, organizationId: randomUUID(), webhookSecret: `whsec_${randomBytes(32).toString("base64")}`,
    async activeProducts(externalId) { assert.equal(externalId, organizationId); activeReads++; if (unavailable) throw new Error("Offline"); return active; },
    async createCheckout(externalId, recipient, product, currency) {
      assert.deepEqual([externalId, recipient, product, currency], [organizationId, email, products.team.month, "eur"]);
      checkouts++;
      checkout = { id: randomUUID(), url: "https://sandbox.polar.sh/checkout/fixture", status: "open", externalCustomerId: externalId, productId: product, currency };
      return checkout;
    },
    async getCheckout() { return checkout; },
    async portal(externalId) { assert.equal(externalId, organizationId); return "https://sandbox.polar.sh/portal/fixture"; },
  };
  const app = buildApp(() => pool.query("SELECT 1"));
  installEngine(app, { pool, clock, billing, hosted: true });
  context.after(() => app.close());
  const login = await app.inject({ method: "POST", url: "/api/v1/session", payload: { email, password } });
  const cookie = login.cookies[0];
  assert.ok(cookie);
  const headers = { cookie: `${cookie.name}=${cookie.value}`, "x-rotabell-csrf": login.json().session.csrf };
  const send = (id: string, route: string) => app.inject({ method: "POST", url: `/api/v1/admin/organizations/${id}/billing/${route}`, headers,
    payload: route === "checkout" ? { plan: "team", interval: "month", currency: "eur" } : undefined });
  assert.equal((await send(other, "checkout")).statusCode, 403);
  const results = await Promise.all([send(organizationId, "checkout"), send(organizationId, "checkout")]);
  assert.ok(results.every((result) => result.statusCode === 200));
  assert.equal(checkouts, 1);
  assert.equal((await app.inject({ method: "POST", url: `/api/v1/admin/organizations/${organizationId}/billing/checkout`, headers,
    payload: { plan: "pro", interval: "year" } })).statusCode, 409);
  assert.equal((await app.inject({ method: "POST", url: `/api/v1/admin/organizations/${organizationId}/billing/checkout`, headers,
    payload: { plan: "team", interval: "month", currency: "usd" } })).statusCode, 409);
  assert.equal((await send(organizationId, "portal")).statusCode, 200);

  active = [products.team.month];
  activeReads = 0;
  const payload = JSON.stringify({ type: "customer.state_changed", timestamp: clock.now().toISOString(),
    data: { external_id: organizationId, organization_id: billing.organizationId } });
  const event = (id: string, valid = true) => {
    const time = String(Math.floor(Date.now() / 1000));
    const key = Buffer.from(valid ? billing.webhookSecret : "fixture-wrong-key", "utf8");
    const signature = createHmac("sha256", key).update(`${id}.${time}.${payload}`).digest("base64");
    return app.inject({ method: "POST", url: "/api/v1/billing/polar/webhook", payload,
      headers: { "content-type": "application/json", "webhook-id": id, "webhook-timestamp": time, "webhook-signature": `v1,${signature}` } });
  };
  const plan = async () => (await pool.query<{ plan: string }>("SELECT plan FROM organizations WHERE id = $1", [organizationId])).rows[0]?.plan;
  assert.equal(await plan(), "free");
  assert.equal((await event("evt_1", false)).statusCode, 403);
  assert.equal(activeReads, 0);
  const replay = await Promise.all([event("evt_1"), event("evt_1")]);
  assert.deepEqual(replay.map(({ statusCode }) => statusCode), [204, 204]);
  assert.equal(activeReads, 1);
  assert.equal(await plan(), "team");

  active = [];
  unavailable = true;
  assert.equal((await event("evt_2")).statusCode, 503);
  assert.equal(await plan(), "team");
  unavailable = false;
  assert.equal((await event("evt_2")).statusCode, 204);
  assert.equal(await plan(), "free");
  assert.equal((await pool.query("SELECT event_id FROM billing_receipts")).rowCount, 2);
});

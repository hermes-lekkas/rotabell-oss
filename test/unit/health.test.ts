// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { installFrontend } from "../../src/api/frontend.js";
import { buildApp } from "../../src/app.js";

test("health reports a successful database probe", async (context) => {
  let probes = 0;
  const app = buildApp(async () => { probes++; });
  context.after(() => app.close());

  const response = await app.inject("/healthz");
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["cache-control"], "no-store");
  assert.deepEqual(response.json(), { status: "ok" });
  assert.deepEqual((await app.inject("/api/v1/healthz")).json(), { status: "ok" });
  assert.equal(probes, 2);
});

test("health reports a database failure without exposing the error", async (context) => {
  const app = buildApp(async () => { throw new Error("private database details"); });
  context.after(() => app.close());

  const response = await app.inject("/healthz");
  assert.equal(response.statusCode, 503);
  assert.deepEqual(response.json(), { status: "unavailable" });
});

test("legal routes redirect cleanly to rendered terms and privacy documents", async (context) => {
  const app = buildApp(async () => undefined);
  installFrontend(app);
  context.after(() => app.close());

  const terms = await app.inject("/terms");
  assert.equal(terms.statusCode, 302);
  assert.equal(terms.headers.location, "/docs/terms.html");

  const privacy = await app.inject("/privacy");
  assert.equal(privacy.statusCode, 302);
  assert.equal(privacy.headers.location, "/docs/privacy.html");
});

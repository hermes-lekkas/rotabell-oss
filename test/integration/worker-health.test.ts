// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { buildApp } from "../../src/app.js";
import { checkWorker } from "../../src/engine/heartbeat.js";
import { tick } from "../../src/engine/worker.js";
import { freshDatabase, TestClock } from "../support/database.js";

test("health requires a completed database tick within two minutes", async (context) => {
  const pool = await freshDatabase(context);
  const clock = new TestClock();
  const app = buildApp(() => checkWorker(pool, clock));
  context.after(() => app.close());
  const health = async () => (await app.inject("/healthz")).statusCode;
  assert.equal(await health(), 503);
  assert.equal(await tick(pool, clock, new Map()), 0);
  assert.equal(await health(), 200);
  clock.advance(119.999);
  assert.equal(await health(), 200);
  clock.advance(0.001);
  assert.equal(await health(), 503);
  await tick(pool, clock, new Map());
  assert.equal(await health(), 200);
});

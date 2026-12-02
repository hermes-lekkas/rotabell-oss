// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { scheduleInput } from "../../src/api/configuration.js";
import { onCallUsers } from "../../src/engine/schedule.js";
import type { Schedule } from "../../src/engine/schedule.js";

function schedule(timezone: string, startDate: string, handoffTime: string): Schedule {
  return { timezone, layers: [{ startDate, handoffTime, shiftDays: 1, users: ["alex", "bea"] }], overrides: [] };
}

test("the spring-forward gap shifts a handoff forward and preserves the next local handoff", () => {
  const rota = schedule("America/New_York", "2026-03-07", "02:30");
  assert.deepEqual(onCallUsers(rota, new Date("2026-03-08T07:29:59.999Z")), ["alex"]);
  assert.deepEqual(onCallUsers(rota, new Date("2026-03-08T07:30:00Z")), ["bea"]);
  assert.deepEqual(onCallUsers(rota, new Date("2026-03-09T06:30:00Z")), ["alex"]);
});

test("a repeated fall-back hour hands off only at its first occurrence", () => {
  const rota = schedule("America/New_York", "2026-10-31", "01:30");
  assert.deepEqual(onCallUsers(rota, new Date("2026-11-01T05:29:59.999Z")), ["alex"]);
  assert.deepEqual(onCallUsers(rota, new Date("2026-11-01T05:30:00Z")), ["bea"]);
  assert.deepEqual(onCallUsers(rota, new Date("2026-11-01T06:29:59.999Z")), ["bea"]);
  assert.deepEqual(onCallUsers(rota, new Date("2026-11-01T06:30:00Z")), ["bea"]);
});

test("timezones and exact boundaries produce the correct local rotation day", () => {
  const athens = schedule("Europe/Athens", "2026-11-30", "09:00");
  const tokyo = schedule("Asia/Tokyo", "2026-11-30", "09:00");
  assert.deepEqual(onCallUsers(athens, new Date("2026-11-30T06:59:59.999Z")), []);
  assert.deepEqual(onCallUsers(athens, new Date("2026-11-30T07:00:00Z")), ["alex"]);
  const instant = new Date("2026-12-01T00:00:00Z");
  assert.deepEqual(onCallUsers(athens, instant), ["alex"]);
  assert.deepEqual(onCallUsers(tokyo, instant), ["bea"]);
});

test("overrides replace rotation layers over a start-inclusive, end-exclusive interval", () => {
  const rota = schedule("UTC", "2026-11-30", "00:00");
  rota.layers.push({ startDate: "2026-11-30", handoffTime: "00:00", shiftDays: 2, users: ["cam", "alex"] });
  rota.layers.push({ startDate: "2026-11-30", handoffTime: "00:00", shiftDays: 1, users: ["alex"] });
  rota.layers.push({ startDate: "2026-11-30", handoffTime: "00:00", shiftDays: 1, users: ["bea"] });
  rota.overrides.push({ userId: "dev", start: new Date("2026-12-01T01:00Z"), end: new Date("2026-12-01T04:00Z") });
  rota.overrides.push({ userId: "eli", start: new Date("2026-12-01T02:00Z"), end: new Date("2026-12-01T03:00Z") });
  assert.deepEqual(onCallUsers(rota, new Date("2026-12-01T00:59:59.999Z")), ["bea", "cam", "alex"]);
  assert.deepEqual(onCallUsers(rota, new Date("2026-12-01T01:00Z")), ["dev"]);
  assert.deepEqual(onCallUsers(rota, new Date("2026-12-01T02:00Z")), ["eli"]);
  assert.deepEqual(onCallUsers(rota, new Date("2026-12-01T03:00Z")), ["dev"]);
  assert.deepEqual(onCallUsers(rota, new Date("2026-12-01T04:00Z")), ["bea", "cam", "alex"]);
});

test("rotation handoff survives a legacy PostgreSQL midnight and new input fits database precision", () => {
  const rota = schedule("UTC", "2026-11-30", "24:00:00");
  assert.deepEqual(onCallUsers(rota, new Date("2026-11-30T23:59:59.999Z")), []);
  assert.deepEqual(onCallUsers(rota, new Date("2026-12-01T00:00:00.000Z")), ["alex"]);
  assert.deepEqual(onCallUsers(rota, new Date("2026-12-02T00:00:00.000Z")), ["bea"]);
  const layer = { startDate: "2026-11-30", shiftDays: 1, users: [randomUUID()] };
  const check = (handoffTime: string) => scheduleInput.safeParse({ name: "On call", timezone: "UTC", layers: [{ ...layer, handoffTime }] });
  assert.equal(check("23:59:59.999999").success, true);
  assert.equal(check("23:59:59.9999999").success, false);
});

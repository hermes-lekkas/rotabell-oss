// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { normalize } from "../../src/api/adapters.js";

test("Grafana and Alertmanager normalize per-alert status and preserve stable identities", () => {
  const firing = { status: "firing", labels: { alertname: "CPU high" }, annotations: { summary: "CPU threshold exceeded" },
    fingerprint: "843a", startsAt: "2026-12-01T10:00:00+02:00", endsAt: "0001-01-01T00:00:00Z" };
  const resolved = { ...firing, status: "resolved", endsAt: "2026-12-01T10:05:00+02:00" };
  for (const provider of ["grafana", "alertmanager"] as const) {
    const [first, second] = normalize(provider, { status: "firing", alerts: [firing, resolved] });
    assert.ok(first && second);
    assert.equal(first.kind, "triggered");
    assert.equal(first.title, "CPU threshold exceeded");
    assert.equal(first.occurredAt.toISOString(), "2026-12-01T08:00:00.000Z");
    assert.equal(second.kind, "resolved");
    assert.equal(second.occurredAt.toISOString(), "2026-12-01T08:05:00.000Z");
    assert.equal(first.dedupKey, second.dedupKey);
    assert.notEqual(first.eventId, second.eventId);
    assert.equal(normalize(provider, { alerts: [{ ...firing, endsAt: resolved.endsAt }] })[0]?.eventId, first.eventId);
  }
});

test("Uptime Kuma handles UTC database timestamps, state changes, and connectivity tests", () => {
  const monitor = { id: 25, name: "Storefront" };
  const down = normalize("uptime-kuma", { monitor, heartbeat: { status: 0, time: "2026-12-01 10:15:00.123" } })[0];
  const up = normalize("uptime-kuma", { monitor, heartbeat: { status: 1, time: "2026-12-01T10:15:30Z" } })[0];
  assert.equal(down?.kind, "triggered");
  assert.equal(down.occurredAt.toISOString(), "2026-12-01T10:15:00.123Z");
  assert.equal(up?.kind, "resolved");
  assert.equal(down.dedupKey, up.dedupKey);
  assert.deepEqual(normalize("uptime-kuma", { monitor: null, heartbeat: null, msg: "Test" }), []);
});

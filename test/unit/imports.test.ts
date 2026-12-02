// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { planImport } from "../../src/imports/plan.js";

for (const provider of ["grafana-oncall", "opsgenie"] as const) {
  test(`previews a ${provider} schedule and escalation export`, async () => {
    const sample = JSON.parse(await readFile(new URL(`../../../test/fixtures/${provider}.json`, import.meta.url), "utf8"));
    const plan = planImport(provider, sample);
    assert.equal(plan.schedules.length, 1);
    assert.deepEqual(plan.schedules[0]?.layers, [{ startDate: "2026-11-30", handoffTime: "09:00:00", shiftDays: 7,
      users: ["alex@example.test", "bea@example.test"] }]);
    assert.deepEqual(plan.policies[0]?.steps, [
      { delaySeconds: 300, targets: [{ schedule: plan.schedules[0]?.sourceId }] },
      { delaySeconds: provider === "opsgenie" ? 1200 : 0, targets: [{ email: "bea@example.test" }] },
    ]);
    assert.equal(plan.policies[0]?.repeat, provider === "opsgenie" ? 1 : 0);
    assert.equal(plan.warnings.length, provider === "grafana-oncall" ? 1 : 0);
  });
}

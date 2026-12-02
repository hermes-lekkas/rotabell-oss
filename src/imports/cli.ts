// SPDX-License-Identifier: AGPL-3.0-only

import { readFile } from "node:fs/promises";
import { identifier } from "../api/http.js";
import { migrateDatabase } from "../db/migrate.js";
import { createPool } from "../db/pool.js";
import { importPlan } from "./apply.js";
import { planImport } from "./plan.js";

async function main() {
  const [provider, file, org, team, mode, ...extra] = process.argv.slice(2);
  if ((provider !== "grafana-oncall" && provider !== "opsgenie") || !file || !identifier.safeParse(org).success
    || !identifier.safeParse(team).success || (mode !== undefined && mode !== "--apply") || extra.length) {
    throw new Error("Usage: npm run import:oncall -- <grafana-oncall|opsgenie> <export.json> <organization-uuid> <team-uuid> [--apply]");
  }
  const plan = planImport(provider, JSON.parse(await readFile(file, "utf8")));
  const pool = createPool();
  try {
    if (mode === "--apply") await migrateDatabase(pool);
    console.log(JSON.stringify(await importPlan(pool, identifier.parse(org), identifier.parse(team), plan, mode === "--apply"), null, 2));
  } finally { await pool.end(); }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Import failed");
  process.exitCode = 1;
});

// SPDX-License-Identifier: AGPL-3.0-only

import { migrateDatabase, rollbackDatabase } from "./migrate.js";
import { createPool } from "./pool.js";

async function main() {
  const args = process.argv.slice(2);
  const up = args.length === 1 && args[0] === "up";
  const down = args.length === 2 && args[0] === "down" && args[1] === "--confirm";
  if (!up && !down) throw new Error("Use `db:migrate` or `db:rollback -- --confirm`");

  const pool = createPool();
  try {
    if (up) {
      await migrateDatabase(pool);
      console.log("Migrations are up to date");
    } else {
      console.log(await rollbackDatabase(pool) ? "Rolled back one migration" : "No migration to roll back");
    }
  } finally {
    await pool.end();
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Migration failed");
  process.exitCode = 1;
});

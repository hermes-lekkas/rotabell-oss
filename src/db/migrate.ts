// SPDX-License-Identifier: AGPL-3.0-only

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { Pool, PoolClient } from "pg";

const directory = new URL("../../../migrations/", import.meta.url);
const config = { migrationsFolder: fileURLToPath(directory) };
const lockId = 0x524f5441;

interface AppliedMigration {
  id: number;
  hash: string;
  created_at: string;
}

async function withMigrationLock<T>(pool: Pool, action: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect();
  let healthy = false;
  try {
    await client.query("SELECT pg_advisory_lock($1::bigint)", [lockId]);
    const result = await action(client);
    await client.query("SELECT pg_advisory_unlock($1::bigint)", [lockId]);
    healthy = true;
    return result;
  } finally {
    client.release(!healthy);
  }
}

async function appliedMigrations(client: PoolClient) {
  const { rows: [table] } = await client.query<{ name: string | null }>(
    "SELECT to_regclass('drizzle.__drizzle_migrations') AS name",
  );
  if (!table?.name) return [];

  const { rows } = await client.query<AppliedMigration>(
    "SELECT id, hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at, id",
  );
  const files = readMigrationFiles(config);
  for (const [index, row] of rows.entries()) {
    const file = files[index];
    if (!file || row.hash !== file.hash || Number(row.created_at) !== file.folderMillis) {
      throw new Error("Applied migration history differs from the checked-in migrations");
    }
  }
  return rows;
}

export function migrateDatabase(pool: Pool) {
  return withMigrationLock(pool, async (client) => {
    await appliedMigrations(client);
    await migrate(drizzle(client), config);
  });
}

export function rollbackDatabase(pool: Pool) {
  return withMigrationLock(pool, async (client) => {
    const latest = (await appliedMigrations(client)).at(-1);
    if (!latest) return false;

    const journal = JSON.parse(await readFile(new URL("meta/_journal.json", directory), "utf8")) as {
      entries: { tag: string; when: number }[];
    };
    const migration = journal.entries.find((entry) => entry.when === Number(latest.created_at));
    if (!migration) throw new Error("Latest migration is missing from the journal");
    const sql = await readFile(new URL(`${migration.tag}.down.sql`, directory), "utf8");

    await client.query("BEGIN");
    try {
      await client.query(sql);
      await client.query("DELETE FROM drizzle.__drizzle_migrations WHERE id = $1", [latest.id]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
    return true;
  });
}

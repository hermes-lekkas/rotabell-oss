// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import type { Pool } from "pg";
import { migrateDatabase, rollbackDatabase } from "../../src/db/migrate.js";
import { createPool } from "../../src/db/pool.js";

export async function rollbackAll(pool: Pool) {
  while (await rollbackDatabase(pool)) continue;
}

export async function freshDatabase(context: TestContext) {
  const url = process.env.ROTABELL_TEST_DATABASE_URL;
  assert.ok(url, "Set ROTABELL_TEST_DATABASE_URL to an empty database dedicated to testing");
  const pool = createPool({ DATABASE_URL: url });
  let migrated = false;
  context.after(async () => {
    try {
      if (migrated) await rollbackAll(pool);
    } finally {
      await pool.end();
    }
  });
  const { rows } = await pool.query<{ existing: number }>(
    "SELECT count(*)::int AS existing FROM pg_tables WHERE schemaname = current_schema()",
  );
  assert.equal(rows[0]?.existing, 0, "The test database schema must be empty");
  await migrateDatabase(pool);
  migrated = true;
  return pool;
}

export async function insertId(pool: Pool, sql: string, values: unknown[] = []) {
  const { rows: [row] } = await pool.query<{ id: string }>(sql, values);
  assert.ok(row);
  return row.id;
}

export class TestClock {
  #time = Date.parse("2026-12-01T10:00:00Z");

  now = () => new Date(this.#time);

  advance(seconds: number) {
    this.#time += seconds * 1_000;
  }
}

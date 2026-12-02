// SPDX-License-Identifier: AGPL-3.0-only

import type { Pool } from "pg";
import type { Clock } from "./incidents.js";

export async function recordTick(pool: Pool, clock: Clock) {
  await pool.query(`INSERT INTO worker_heartbeat (last_completed_at) VALUES ($1) ON CONFLICT (singleton) DO UPDATE
    SET last_completed_at = greatest(worker_heartbeat.last_completed_at, excluded.last_completed_at)`, [clock.now()]);
}

export async function checkWorker(pool: Pool, clock: Clock) {
  const { rows: [heartbeat] } = await pool.query<{ healthy: boolean }>(`SELECT last_completed_at > $1 AS healthy
    FROM worker_heartbeat WHERE singleton = true`, [new Date(clock.now().getTime() - 120_000)]);
  if (!heartbeat?.healthy) throw new Error("Last completed worker tick is stale");
}

// SPDX-License-Identifier: AGPL-3.0-only

import pg from "pg";

export function readPort(value: string) {
  const port = Number(value);
  if (!/^\d+$/.test(value) || !Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error("Port must be an integer from 1 to 65535");
  }
  return port;
}

export function createPool(env: NodeJS.ProcessEnv = process.env, max = 10) {
  const options = { connectionTimeoutMillis: 5_000, application_name: "rotabell", max };

  if (env.DATABASE_URL) {
    const url = URL.parse(env.DATABASE_URL);
    if (!url || !["postgresql:", "postgres:"].includes(url.protocol)) {
      throw new Error("DATABASE_URL must be a PostgreSQL connection URL");
    }
    return new pg.Pool({ ...options, connectionString: env.DATABASE_URL });
  }

  const { PGHOST, PGPORT = "5432", PGUSER, PGPASSWORD, PGDATABASE } = env;
  if (!PGHOST || !PGUSER || !PGPASSWORD || !PGDATABASE) {
    throw new Error("Set DATABASE_URL or provide PGHOST, PGUSER, PGPASSWORD, and PGDATABASE");
  }
  return new pg.Pool({
    ...options,
    host: PGHOST,
    port: readPort(PGPORT),
    user: PGUSER,
    password: PGPASSWORD,
    database: PGDATABASE,
  });
}

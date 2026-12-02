// SPDX-License-Identifier: AGPL-3.0-only

import Fastify, { LogController } from "fastify";

export function buildApp(probeDatabase: () => Promise<unknown>, logger = false, trustedProxies: string[] = []) {
  const app = Fastify({ logger, trustProxy: trustedProxies.length ? trustedProxies : false,
    logController: new LogController({ disableRequestLogging: true }) });

  for (const path of ["/healthz", "/api/v1/healthz"]) app.get(path, async (_request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      await probeDatabase();
      return { status: "ok" };
    } catch {
      return reply.code(503).send({ status: "unavailable" });
    }
  });

  return app;
}

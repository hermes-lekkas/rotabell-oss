// SPDX-License-Identifier: AGPL-3.0-only

import { fileURLToPath } from "node:url";
import serveStatic from "@fastify/static";
import type { FastifyInstance } from "fastify";

export function installFrontend(app: FastifyInstance) {
  const root = fileURLToPath(new URL("../../web/", import.meta.url));
  app.get("/terms", (_request, reply) => reply.redirect("/docs/terms.html"));
  app.get("/privacy", (_request, reply) => reply.redirect("/docs/privacy.html"));
  app.register(serveStatic, {
    root,
    index: ["index.html"],
    setHeaders(reply) {
      reply.header("X-Content-Type-Options", "nosniff");
      reply.header("Referrer-Policy", "no-referrer");
      reply.header("Content-Security-Policy", "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    },
  });
}

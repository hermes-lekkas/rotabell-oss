// SPDX-License-Identifier: AGPL-3.0-only

import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

export const identifier = z.uuid();
export const isLoopbackHost = (host: string) => ["localhost", "127.0.0.1", "::1", "[::1]"].includes(host.toLowerCase());
export const timestamp = z.iso.datetime({ offset: true }).transform((value) => new Date(value));
export const alertPayload = z.object({
  eventId: z.string().min(1).max(512),
  dedupKey: z.string().min(1).max(512),
  title: z.string().trim().min(1).max(500),
  kind: z.enum(["triggered", "resolved"]),
  occurredAt: timestamp,
});

export function bearerCheck(secret: string) {
  const hash = (value: string) => createHash("sha256").update(value).digest();
  const expected = hash(`Bearer ${secret}`);
  return (value?: string) => timingSafeEqual(hash(value ?? ""), expected);
}

export function requireBearer(secret: string) {
  const valid = bearerCheck(secret);
  return async (request: FastifyRequest, reply: FastifyReply) => {
    if (!valid(request.headers.authorization)) {
      return reply.header("www-authenticate", "Bearer").code(401).send({ error: "Unauthorized" });
    }
  };
}

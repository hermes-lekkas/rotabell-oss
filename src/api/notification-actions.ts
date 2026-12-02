// SPDX-License-Identifier: AGPL-3.0-only

import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import type { DeliveryMessage } from "../engine/delivery.js";
import { setIncidentState } from "../engine/incidents.js";
import type { Clock } from "../engine/incidents.js";
import { identifier } from "./http.js";

const claim = z.strictObject({
  organizationId: identifier, incidentId: identifier, userId: identifier,
  generation: z.int().nonnegative(), expires: z.int().positive(), action: z.enum(["acknowledge", "resolve"]),
});
const path = "/notification-action";
type Claim = z.infer<typeof claim>;

export function createActionLinks(publicUrl: string, secret: string, clock: Clock, ttlMs = 86_400_000) {
  const base = URL.parse(publicUrl);
  const localHttp = base?.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname);
  if (!base || (!localHttp && base.protocol !== "https:") || base.username || base.password) {
    throw new Error("ROTABELL_PUBLIC_URL must be an HTTPS URL or a loopback HTTP URL");
  }
  if (Buffer.byteLength(secret) < 32) throw new Error("ROTABELL_ACTION_SECRET must be at least 32 bytes");
  const origin = base.origin;
  const sign = (value: string) => createHmac("sha256", secret).update(value).digest();
  return {
    links({ organizationId, incidentId, userId, generation }: DeliveryMessage) {
      const expires = clock.now().getTime() + ttlMs;
      function url(action: Claim["action"]) {
        const value = Buffer.from(JSON.stringify({ organizationId, incidentId, userId, generation, expires, action })).toString("base64url");
        const link = new URL(path, origin);
        link.searchParams.set("token", `${value}.${sign(value).toString("base64url")}`);
        return link.toString();
      }
      return { acknowledge: url("acknowledge"), resolve: url("resolve") };
    },
    verify(token: unknown): Claim | null {
      if (typeof token !== "string") return null;
      const match = /^([A-Za-z0-9_-]{1,2048})\.([A-Za-z0-9_-]{43})$/.exec(token);
      if (!match?.[1] || !match[2]) return null;
      const expected = sign(match[1]);
      const supplied = Buffer.from(match[2], "base64url");
      if (!timingSafeEqual(expected, supplied) || supplied.toString("base64url") !== match[2]) return null;
      try {
        const data = claim.parse(JSON.parse(Buffer.from(match[1], "base64url").toString("utf8")));
        return data.expires > clock.now().getTime() ? data : null;
      } catch {
        return null;
      }
    },
  };
}

export type ActionLinks = ReturnType<typeof createActionLinks>;

function html(reply: FastifyReply, heading: string, body = "") {
  return reply.header("cache-control", "no-store").header("referrer-policy", "no-referrer")
    .header("content-security-policy", "default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'")
    .type("text/html; charset=utf-8")
    .send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${heading} · Rotabell</title><main><h1>${heading}</h1>${body}</main></html>`);
}

export async function registerNotificationActions(app: FastifyInstance, { pool, clock, actions }: { pool: Pool; clock: Clock; actions: ActionLinks }) {
  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 1024 }, (_request, _body, done) => done(null, {}));
  app.get<{ Querystring: { token?: string } }>(path, async ({ query }, reply) => {
    const data = actions.verify(query.token);
    if (!data) return html(reply.code(403), "This notification link is invalid or expired");
    const title = data.action === "acknowledge" ? "Acknowledge incident" : "Resolve incident";
    return html(reply, title, `<form method="post"><button type="submit" name="confirm" value="1">${title}</button></form>`);
  });
  app.post<{ Querystring: { token?: string } }>(path, { bodyLimit: 1024 }, async ({ query }, reply) => {
    const data = actions.verify(query.token);
    if (!data) return html(reply.code(403), "This notification link is invalid or expired");
    const state = data.action === "acknowledge" ? "acknowledged" : "resolved";
    const changed = await setIncidentState(pool, clock, data.organizationId, data.incidentId, state, data);
    if (!changed) return html(reply.code(409), "This page belongs to an earlier escalation");
    return html(reply, changed.state === "acknowledged" ? "Incident acknowledged" : "Incident resolved");
  });
}

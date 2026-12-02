// SPDX-License-Identifier: AGPL-3.0-only

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import type { Clock } from "../engine/incidents.js";
import { readSession } from "./sessions.js";

const lifetimeSeconds = 600;
const format = /^[A-Za-z0-9_-]{40}$/;
const signature = (key: string, value: Buffer) => createHmac("sha256", key).update(value).digest().subarray(0, 16);

export function telegramCode(key: string, now: Date) {
  const value = randomBytes(14);
  value.writeUInt32BE(Math.floor(now.getTime() / 1_000));
  return Buffer.concat([value, signature(key, value)]).toString("base64url");
}

export function validTelegramCode(code: unknown, key: string, now: Date): code is string {
  if (typeof code !== "string" || !format.test(code)) return false;
  const decoded = Buffer.from(code, "base64url");
  const value = decoded.subarray(0, 14);
  const elapsed = Math.floor(now.getTime() / 1_000) - value.readUInt32BE();
  return elapsed >= 0 && elapsed < lifetimeSeconds && timingSafeEqual(decoded.subarray(14), signature(key, value));
}

export function telegramDestination(updates: { message?: { text?: string; chat?: { id: number; type: string } } }[], code: string) {
  const ids = new Set(updates.filter(({ message }) => message?.chat?.type === "private" && message.text === `/start ${code}`)
    .map(({ message }) => message?.chat?.id));
  return ids.size === 1 ? [...ids][0] : undefined;
}

export function registerTelegramLink(app: FastifyInstance, pool: Pool, clock: Clock, path: string, token: string) {
  async function telegram<T>(method: string, data: object): Promise<T> {
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(5_000),
      headers: { "content-type": "application/json" }, body: JSON.stringify(data),
    }).catch(() => null);
    const result = await response?.json().catch(() => null) as { ok?: boolean; result: T } | null;
    if (!response?.ok || !result?.ok) throw new Error("Telegram unavailable");
    return result.result;
  }
  type UserParams = { Params: { organizationId: string; userId: string } };
  app.post<UserParams>(path, async (request, reply) => {
    const session = await readSession(pool, clock, request);
    if (!session || session.userId !== request.params.userId) return reply.code(403).send({ error: "Link your own Telegram chat" });
    try {
      const { username } = await telegram<{ username: string }>("getMe", {});
      if (!/^[\w]+$/.test(username)) throw new Error("Invalid Telegram bot name");
      const code = telegramCode(session.csrf, clock.now());
      return { code, url: `https://t.me/${username}?start=${code}` };
    } catch { return reply.code(502).send({ error: "Telegram could not be reached. You can enter a chat ID manually." }); }
  });
  app.post<UserParams & { Body: { code?: string } }>(`${path}/confirm`, async (request, reply) => {
    const session = await readSession(pool, clock, request);
    if (!session || session.userId !== request.params.userId) return reply.code(403).send({ error: "Link your own Telegram chat" });
    const code = request.body?.code;
    if (!validTelegramCode(code, session.csrf, clock.now())) return reply.code(400).send({ error: "Request a new Telegram link" });
    let destination: number | undefined;
    try {
      destination = telegramDestination(await telegram("getUpdates", { limit: 100, timeout: 0, allowed_updates: ["message"] }), code);
    } catch { return reply.code(502).send({ error: "Telegram could not be reached. You can enter a chat ID manually." }); }
    if (!destination) return reply.code(404).send({ error: "Open the private Telegram link and press Start before checking again." });
    await pool.query(`INSERT INTO contact_methods (organization_id, user_id, channel, destination)
      VALUES ($1, $2, 'telegram', $3) ON CONFLICT (organization_id, user_id, channel, destination) DO UPDATE SET enabled = true`,
    [session.organizationId, session.userId, String(destination)]);
    return { connected: true };
  });
}

// SPDX-License-Identifier: AGPL-3.0-only

import { createHash, randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { connectSmtp } from "../channels/email.js";
import { transact } from "../db/transaction.js";

export const signupEmail = z.email().max(254).transform((email) => email.toLowerCase());
export const signupToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export type SignupMailer = (email: string, url: string) => Promise<void>;

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const minute = 60_000;

export function signupSmtp(from: string, connection: string): SignupMailer {
  if (!signupEmail.safeParse(from).success) throw new Error("ROTABELL_SIGNUP_SMTP_FROM must be an email address");
  const send = connectSmtp(connection);
  return async (to, url) => {
    const result = await send({ from, to, subject: "Verify your Rotabell email", text: `Open this link to verify your email and create a Rotabell workspace. It expires in 30 minutes.\n\n${url}\n\nIf you did not request this, you can ignore this email.` });
    if (!result.accepted.length) throw new Error("Verification email was not accepted");
  };
}

export async function requestSignup(pool: Pool, email: string, address: string, now: Date, perHour: number) {
  const token = randomBytes(32).toString("base64url");
  const addressHash = digest(address);
  const hourAgo = new Date(now.getTime() - 60 * minute);
  const halfHourAgo = new Date(now.getTime() - 30 * minute);
  const expires = new Date(now.getTime() + 30 * minute);
  return transact(pool, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [0x524f5453]);
    await client.query("DELETE FROM signup_tokens WHERE created_at <= $1", [hourAgo]);
    const { rows: [attempts] } = await client.query<{ total: number; address: number; email: number }>(`SELECT count(*)::int AS total,
      count(*) FILTER (WHERE address_hash = $1 AND created_at > $3)::int AS address,
      count(*) FILTER (WHERE email = $2 AND created_at > $3)::int AS email FROM signup_tokens`, [addressHash, email, halfHourAgo]);
    if (!attempts || attempts.total >= perHour || attempts.address >= 10 || attempts.email >= 3) return null;
    await client.query("INSERT INTO signup_tokens (token_hash, email, address_hash, created_at, expires_at) VALUES ($1, $2, $3, $4, $5)",
      [digest(token), email, addressHash, now, expires]);
    return token;
  });
}

export async function consumeSignup(client: PoolClient, token: string, now: Date) {
  const { rows: [verified] } = await client.query<{ email: string }>(`UPDATE signup_tokens SET consumed_at = $2
    WHERE token_hash = $1 AND expires_at > $2 AND consumed_at IS NULL RETURNING email`, [digest(token), now]);
  return verified?.email;
}

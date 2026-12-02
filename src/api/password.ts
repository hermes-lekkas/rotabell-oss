// SPDX-License-Identifier: AGPL-3.0-only

import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { z } from "zod";

export const passwordInput = z.string().min(12).max(128);
const options = { N: 2 ** 15, r: 8, p: 3, maxmem: 40 * 1024 * 1024 };

function derive(password: string, salt: Buffer) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 32, options, (error, key) => error ? reject(error) : resolve(key));
  });
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const key = await derive(password, salt);
  return `scrypt$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

export async function verifyPassword(password: string, stored?: string) {
  const [, salt, hash] = stored?.split("$") ?? [];
  const expected = hash ? Buffer.from(hash, "base64url") : Buffer.alloc(32);
  const key = await derive(password, salt ? Buffer.from(salt, "base64url") : Buffer.alloc(16));
  return !!stored && expected.length === key.length && timingSafeEqual(key, expected);
}

// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { telegramCode, telegramDestination, validTelegramCode } from "../../src/api/telegram-link.js";

test("Telegram connection requires the session's fresh code in exactly one private chat", () => {
  const now = new Date("2026-12-01T10:00:00Z");
  const code = telegramCode("test-session-a", now);
  assert.equal(validTelegramCode(code, "test-session-a", now), true);
  assert.equal(validTelegramCode(code, "test-session-b", now), false);
  assert.equal(validTelegramCode(code, "test-session-a", new Date(now.getTime() + 600_000)), false);
  const unrelated = { message: { text: "/start unlinked", chat: { id: 11, type: "private" } } };
  const group = { message: { text: `/start ${code}`, chat: { id: 22, type: "group" } } };
  const match = { message: { text: `/start ${code}`, chat: { id: 33, type: "private" } } };
  assert.equal(telegramDestination([unrelated, group, match], code), 33);
  assert.equal(telegramDestination([match, { message: { ...match.message, chat: { id: 44, type: "private" } } }], code), undefined);
});

// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

test("the service worker displays push actions and opens only same-origin incident links", async () => {
  const origin = "https://rotabell.example";
  const handlers = new Map<string, (event: unknown) => void>();
  const shown: { title: string; options: { actions: unknown[] } }[] = [];
  const opened: string[] = [];
  const self = {
    location: { origin }, addEventListener: (name: string, handler: (event: unknown) => void) => handlers.set(name, handler),
    registration: { showNotification: async (title: string, options: { actions: unknown[] }) => { shown.push({ title, options }); } },
    clients: { openWindow: async (url: string) => { opened.push(url); } },
  };
  const script = await readFile(new URL("../../../web/public/sw.js", import.meta.url), "utf8");
  runInNewContext(script, { self, URL });
  const waitUntil = (pending: Promise<unknown>) => { void pending; };
  const own = `${origin}/notification-action?token=fixture`;
  handlers.get("push")?.({ waitUntil, data: { json: () => ({ title: "Website", acknowledgeUrl: own, resolveUrl: own }) } });
  assert.equal(shown[0]?.title, "Website");
  assert.equal(shown[0]?.options.actions.length, 2);
  handlers.get("notificationclick")?.({ waitUntil, action: "acknowledge", notification: { close() {}, data: { acknowledge: own } } });
  handlers.get("notificationclick")?.({ waitUntil, action: "resolve", notification: { close() {}, data: { resolve: "https://external.example/notification-action" } } });
  assert.deepEqual(opened, [own, `${origin}/`]);
});

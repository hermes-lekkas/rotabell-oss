// SPDX-License-Identifier: AGPL-3.0-only

import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { marked } from "marked";

const pages = [
  ["index", "Quickstart"], ["deployment", "Deployment and recovery"], ["integrations/monitoring", "Monitoring webhooks"],
  ["integrations/generic", "Home Assistant and n8n"], ["integrations/delivery", "Notification channels"],
  ["migration/grafana-oncall", "Migrate from Grafana OnCall"], ["migration/opsgenie", "Migrate from Opsgenie"], ["demo", "Demo recording"],
  ["terms", "Terms of service"], ["privacy", "Privacy policy"],
] as const;
const source = new URL("../../../docs/", import.meta.url);
const target = new URL("../../web/docs/", import.meta.url);

await mkdir(target, { recursive: true });
await copyFile(new URL("site.css", source), new URL("site.css", target));
for (const [page, title] of pages) {
  const markdown = await readFile(new URL(`${page}.md`, source), "utf8");
  const routed = markdown.replace(/\]\(((?![a-z]+:)[^)\s]+)\.md(#[^)\s]+)?\)/gi,
    (_link, path: string, anchor?: string) => `](${path}.html${anchor ?? ""})`);
  const nav = pages.map(([url, name]) => `<li><a href="/docs/${url}.html"${url === page ? ' aria-current="page"' : ""}>${name}</a></li>`).join("");
  const html = `<!doctype html>
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Rotabell docs</title><link rel="stylesheet" href="/docs/site.css"></head><body>
<header><a href="/docs/">Rotabell docs</a><a href="/">Open app</a></header>
<div class="layout"><nav aria-label="Documentation"><ul>${nav}</ul></nav><main>${marked.parse(routed, { async: false })}</main></div>
</body></html>`;
  const file = new URL(`${page}.html`, target);
  await mkdir(dirname(fileURLToPath(file)), { recursive: true });
  await writeFile(file, html);
}

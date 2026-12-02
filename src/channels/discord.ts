// SPDX-License-Identifier: AGPL-3.0-only

import type { ActionLinks } from "../api/notification-actions.js";
import type { DeliveryChannel } from "../engine/delivery.js";
import { httpsDestination, invalidDestination, postWebhook, text } from "./http.js";

const suppressEmbeds = 1 << 2;

export function discordChannel(actions?: ActionLinks, transport: typeof fetch = fetch): DeliveryChannel {
  return {
    replaySafe: false,
    async send(message) {
      const url = httpsDestination(message.destination);
      if (!url || !["discord.com", "discordapp.com"].includes(url.hostname)
        || !/^\/api\/(v\d+\/)?webhooks\/\d+\/[\w.-]+$/.test(url.pathname)) return invalidDestination;
      const thread = url.searchParams.get("thread_id");
      url.search = "";
      url.searchParams.set("wait", "true");
      if (thread && /^\d+$/.test(thread)) url.searchParams.set("thread_id", thread);
      const links = actions?.links(message);
      if (links) url.searchParams.set("with_components", "true");
      const content = text(message).replace(/[\\`*_~|[\]<>#]/g, "\\$&");
      return postWebhook(transport, url, { content, flags: suppressEmbeds, allowed_mentions: { parse: [] }, components: links ? [
        { type: 1, components: [
          { type: 2, style: 5, label: "Acknowledge", url: links.acknowledge },
          { type: 2, style: 5, label: "Resolve", url: links.resolve },
        ] },
      ] : undefined }, message.signal);
    },
  };
}

// SPDX-License-Identifier: AGPL-3.0-only

import type { ActionLinks } from "../api/notification-actions.js";
import type { DeliveryChannel } from "../engine/delivery.js";
import { httpsDestination, invalidDestination, postWebhook, text } from "./http.js";

export function slackChannel(actions?: ActionLinks, transport: typeof fetch = fetch): DeliveryChannel {
  return {
    replaySafe: false,
    async send(message) {
      const url = httpsDestination(message.destination);
      if (!url || !["hooks.slack.com", "hooks.slack-gov.com"].includes(url.hostname)
        || !/^\/services\/[\w-]+\/[\w-]+\/[\w-]+$/.test(url.pathname) || url.search) return invalidDestination;
      const label = text(message);
      const links = actions?.links(message);
      const body = { text: label, mrkdwn: false, unfurl_links: false, unfurl_media: false, blocks: [
        { type: "section", text: { type: "plain_text", text: label } },
        ...(links ? [{ type: "actions", elements: [
          { type: "button", text: { type: "plain_text", text: "Acknowledge" }, url: links.acknowledge, action_id: "acknowledge" },
          { type: "button", text: { type: "plain_text", text: "Resolve" }, url: links.resolve, action_id: "resolve" },
        ] }] : []),
      ] };
      return postWebhook(transport, url, body, message.signal);
    },
  };
}

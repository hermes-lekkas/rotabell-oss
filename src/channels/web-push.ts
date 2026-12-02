// SPDX-License-Identifier: AGPL-3.0-only

import { generateRequestDetails } from "web-push";
import type { RequestOptions } from "web-push";
import { z } from "zod";
import type { ActionLinks } from "../api/notification-actions.js";
import type { DeliveryChannel, DeliveryOutcome } from "../engine/delivery.js";
import { httpsDestination, invalidDestination, providerFailure } from "./http.js";

const subscription = z.object({ endpoint: z.string().max(2048), keys: z.object({ p256dh: z.string(), auth: z.string() }) });

function pushHost(host: string) {
  return host === "fcm.googleapis.com" || host === "updates.push.services.mozilla.com"
    || host.endsWith(".push.apple.com") || host.endsWith(".notify.windows.com") || host.endsWith(".notify.live.net");
}

export function webPushChannel(vapidDetails: NonNullable<RequestOptions["vapidDetails"]>, actions?: ActionLinks,
  transport: typeof fetch = fetch): DeliveryChannel {
  return {
    replaySafe: false,
    async send(message): Promise<DeliveryOutcome> {
      let request;
      try {
        const target = subscription.parse(JSON.parse(message.destination));
        const endpoint = httpsDestination(target.endpoint);
        if (!endpoint || !pushHost(endpoint.hostname)) return invalidDestination;
        const links = actions?.links(message);
        const payload = JSON.stringify({ title: message.serviceName, body: message.title, tag: message.notificationId,
          acknowledgeUrl: links?.acknowledge, resolveUrl: links?.resolve });
        request = generateRequestDetails(target, payload, { vapidDetails, TTL: 300, urgency: "high" });
      } catch {
        return invalidDestination;
      }
      try {
        const response = await transport(request.endpoint, { method: "POST", redirect: "error", signal: message.signal,
          headers: Object.fromEntries(Object.entries(request.headers).map(([name, value]) => [name, String(value)])),
          body: request.body ? new Uint8Array(request.body) : undefined });
        await response.body?.cancel();
        return response.ok ? { status: "sent" } : providerFailure(response.status, Number(response.headers.get("retry-after")) || undefined);
      } catch {
        return { status: "uncertain", errorCode: "network_error" };
      }
    },
  };
}

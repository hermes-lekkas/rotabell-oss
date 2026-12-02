// SPDX-License-Identifier: AGPL-3.0-only

import type { ActionLinks } from "../api/notification-actions.js";
import type { DeliveryChannel } from "../engine/delivery.js";
import { invalidDestination, postJson, providerFailure, text } from "./http.js";

interface BotReply { ok?: boolean; error_code?: number; description?: string; parameters?: { retry_after?: number }; result?: { message_id?: number } }

export function telegramChannel(token: string, actions?: ActionLinks, transport: typeof fetch = fetch): DeliveryChannel {
  if (!/^\d+:[A-Za-z0-9_-]{30,}$/.test(token)) throw new Error("ROTABELL_TELEGRAM_BOT_TOKEN has an invalid format");
  const url = `https://api.telegram.org/bot${token}/sendMessage`;
  return {
    replaySafe: false,
    async send(message) {
      if (!/^(?:-?[1-9]\d{0,16}|@[A-Za-z0-9_]{5,32})$/.test(message.destination)) return invalidDestination;
      const links = actions?.links(message);
      const buttons = links ? [[{ text: "Acknowledge", url: links.acknowledge }, { text: "Resolve", url: links.resolve }]] : undefined;
      const body = { chat_id: message.destination, text: text(message), link_preview_options: { is_disabled: true } };
      try {
        async function deliver(payload: object) {
          const response = await postJson(transport, url, payload, message.signal);
          return { response, result: await response.json().catch(() => null) as BotReply | null };
        }
        let { response, result } = await deliver({ ...body, reply_markup: buttons ? { inline_keyboard: buttons } : undefined });
        if (links && response.status === 400 && result?.description?.includes("BUTTON_URL_INVALID")) {
          ({ response, result } = await deliver({ ...body, text: `${body.text}\n\nAcknowledge: ${links.acknowledge}\nResolve: ${links.resolve}` }));
        }
        if (response.ok && result?.ok === true) return { status: "sent", receiptId: result.result?.message_id?.toString() };
        if (response.ok && !result?.error_code) return { status: "uncertain", errorCode: "invalid_provider_reply" };
        return providerFailure(result?.error_code ?? response.status, result?.parameters?.retry_after);
      } catch {
        return { status: "uncertain", errorCode: "network_error" };
      }
    },
  };
}

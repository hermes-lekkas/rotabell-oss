// SPDX-License-Identifier: AGPL-3.0-only

import type { DeliveryMessage, DeliveryOutcome } from "../engine/delivery.js";

export const invalidDestination = { status: "permanent", errorCode: "invalid_destination" } as const;
export const text = ({ title, serviceName }: DeliveryMessage) => `${serviceName}: ${title}`;

export function httpsDestination(value: string) {
  const url = URL.parse(value);
  return url?.protocol === "https:" && !url.port && !url.username && !url.password && !url.hash ? url : null;
}

export function providerFailure(code: number, retryAfter?: number): DeliveryOutcome {
  if (code === 429 || code === 503) return { status: "retryable", errorCode: `provider_${code}`, retryAfterSeconds: retryAfter };
  if (code >= 500) return { status: "uncertain", errorCode: `provider_${code}` };
  return { status: "permanent", errorCode: `provider_${code}` };
}

export function postJson(transport: typeof fetch, url: URL | string, body: unknown, signal: AbortSignal) {
  return transport(url, { method: "POST", redirect: "error", signal, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

export async function postWebhook(transport: typeof fetch, url: URL, body: unknown, signal: AbortSignal): Promise<DeliveryOutcome> {
  try {
    const response = await postJson(transport, url, body, signal);
    await response.body?.cancel();
    return response.ok ? { status: "sent" } : providerFailure(response.status, Number(response.headers.get("retry-after")) || undefined);
  } catch {
    return { status: "uncertain", errorCode: "network_error" };
  }
}

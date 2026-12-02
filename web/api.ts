// SPDX-License-Identifier: AGPL-3.0-only

import type { BrowserSession } from "../src/api/sessions.js";
import type { readIncident } from "../src/engine/incidents.js";
import type { Dashboard } from "../src/api/dashboard.js";

export type { BrowserSession, Dashboard };
export type Incident = NonNullable<Awaited<ReturnType<typeof readIncident>>>;
export interface Boot { needsSetup: boolean; session: BrowserSession | null; setupTokenRequired?: boolean; signupAvailable?: boolean }

export async function request<T>(path: string, method = "GET", body?: unknown, csrf?: string): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(csrf ? { "x-rotabell-csrf": csrf } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 204) return undefined as T;
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? `Request failed (${response.status})`);
  return result as T;
}

export function api(session: BrowserSession) {
  const root = `/api/v1/admin/organizations/${session.organizationId}`;
  return <T,>(path: string, method = "GET", body?: unknown) => request<T>(root + path, method, body, session.csrf);
}

export type Api = ReturnType<typeof api>;
export const readableTime = (time: string | Date) => new Date(time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

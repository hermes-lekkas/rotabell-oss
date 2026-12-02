// SPDX-License-Identifier: AGPL-3.0-only

import { useEffect, useState } from "react";
import { readableTime } from "./api.js";
import type { Api, Dashboard, Incident } from "./api.js";

interface Delivery { id: string; userId: string; status: string; attempts: { number: number; channel: string; outcome: string; errorCode: string | null }[] }
const label = (value: string) => value[0]?.toUpperCase() + value.slice(1).replaceAll("_", " ");
export function Badge({ state }: { state: string }) { return <span className={`badge ${state}`}>{label(state)}</span>; }

export function IncidentList({ dashboard }: { dashboard: Dashboard }) {
  if (!dashboard.incidents.length) return <p className="empty">No incidents yet.</p>;
  return <ul className="rows" aria-label="Incidents">{dashboard.incidents.map((incident) => <li key={incident.id}>
    <a className="row" href={`#incidents/${incident.id}`}>
      <span className="row-title"><strong>{incident.title}</strong><small>{dashboard.services.find(({ id }) => id === incident.serviceId)?.name}</small></span>
      <Badge state={incident.state} /><time>{readableTime(incident.createdAt)}</time>
    </a>
  </li>)}</ul>;
}

export function IncidentDetail({ id, api, dashboard }: { id: string; api: Api; dashboard: Dashboard }) {
  const [incident, setIncident] = useState<Incident | null>(null);
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  async function refresh() {
    const [detail, log] = await Promise.all([api<Incident>(`/incidents/${id}`), api<{ notifications: Delivery[] }>(`/incidents/${id}/notifications`)]);
    setIncident(detail);
    setDeliveries(log.notifications);
  }
  useEffect(() => {
    const load = () => { void refresh().catch((error: Error) => setError(error.message)); };
    load();
    const timer = setInterval(load, 5_000);
    return () => clearInterval(timer);
  }, [id, api]);
  async function act(action: "acknowledge" | "resolve") {
    setPending(true);
    setError("");
    try { await api(`/incidents/${id}/${action}`, "POST"); await refresh(); }
    catch (error) { setError((error as Error).message); }
    finally { setPending(false); }
  }
  if (!incident) return <p role={error ? "alert" : "status"}>{error || "Loading incident…"}</p>;
  const userName = (id: unknown) => dashboard.users.find((user) => user.id === id)?.displayName;
  return <>
    <a className="back" href="#incidents">← Incidents</a>
    <header className="page-header"><div><h1>{incident.title}</h1><p>{readableTime(incident.createdAt)}</p></div><Badge state={incident.state} /></header>
    {incident.state !== "resolved" && <div className="actions">
      {incident.state === "triggered" && <button className="primary" disabled={pending} onClick={() => void act("acknowledge")}>Acknowledge</button>}
      <button disabled={pending} onClick={() => void act("resolve")}>Resolve</button>
    </div>}
    {error && <p className="error" role="alert">{error}</p>}
    <section className="panel"><h2>Timeline</h2><ol className="timeline">{incident.timeline.map((event) => <li key={event.id}>
      <div><strong>{label(event.kind)}</strong><small>{[userName(event.details.userId), event.details.channel, event.details.errorCode].filter(Boolean).join(" · ")}</small></div>
      <time>{readableTime(event.createdAt)}</time>
    </li>)}</ol></section>
    <section className="panel"><h2>Notifications</h2>{deliveries.length ? <ul className="rows">{deliveries.map((delivery) => <li className="row" key={delivery.id}>
      <span className="row-title"><strong>{userName(delivery.userId) ?? "Responder"}</strong><small>{delivery.attempts.map(({ channel, outcome }) => `${channel} · ${outcome}`).join(", ")}</small></span>
      <Badge state={delivery.status} />
    </li>)}</ul> : <p className="empty">No notifications yet.</p>}</section>
  </>;
}

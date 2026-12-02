// SPDX-License-Identifier: AGPL-3.0-only

import { useCallback, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { api, request } from "./api.js";
import type { Boot, BrowserSession, Dashboard } from "./api.js";
import { Auth, HostedSignup } from "./auth.js";
import { Billing } from "./billing.js";
import { Policies, Schedules } from "./editors.js";
import { IncidentDetail, IncidentList } from "./incidents.js";
import { Onboarding } from "./onboarding.js";
import { People, Services } from "./settings.js";
import "./style.css";

function Overview({ dashboard }: { dashboard: Dashboard }) {
  return <>
    <header className="page-header"><div><h1>Overview</h1><p>{dashboard.organization?.name}</p></div></header>
    <section className="panel"><h2>On call now</h2>{dashboard.schedules.length ? <ul className="rows">
      {dashboard.schedules.map((schedule) => <li key={schedule.id} className="row">
        <span className="row-title"><strong>{schedule.name}</strong><small>{schedule.timezone}</small></span>
        <span>{schedule.userIds?.map((id) => dashboard.users.find((user) => user.id === id)?.displayName).filter(Boolean).join(", ") || "Nobody on call"}</span>
      </li>)}
    </ul> : <p className="empty">No rotations yet.</p>}</section>
    <section className="panel"><div className="section-heading"><h2>Recent incidents</h2><a href="#incidents">View all</a></div><IncidentList dashboard={dashboard} /></section>
  </>;
}

function Workspace({ session, signOut }: { session: BrowserSession; signOut: () => void }) {
  const client = useMemo(() => api(session), [session]);
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [error, setError] = useState("");
  const [route, setRoute] = useState(location.hash.slice(1));
  const [wizard, setWizard] = useState<boolean | null>(null);
  const refresh = useCallback(async () => {
    const data = await client<Dashboard>("/dashboard");
    setDashboard(data);
    setWizard((current) => current ?? (session.role === "admin" && !data.services.length));
  }, [client, session.role]);
  useEffect(() => {
    const change = () => setRoute(location.hash.slice(1));
    window.addEventListener("hashchange", change);
    const load = () => { void refresh().catch((error: Error) => setError(error.message)); };
    load();
    const timer = setInterval(load, 15_000);
    return () => { window.removeEventListener("hashchange", change); clearInterval(timer); };
  }, [refresh]);
  const incidentId = route.startsWith("incidents/") ? route.split("/")[1] : undefined;
  const section = route.split("/")[0] ?? "";
  const editable = session.role === "admin";
  const editors = dashboard ? { dashboard, api: client, refresh, editable } : null;
  const links = [["", "Overview"], ["incidents", "Incidents"], ["schedules", "Schedules"], ["policies", "Policies"], ["services", "Services"], ["people", "People"]];
  if (dashboard?.plan) links.push(["billing", "Billing"]);
  if (wizard && dashboard) return <Onboarding session={session} dashboard={dashboard} api={client} finish={() => {
    setWizard(false);
    void refresh().catch((error: Error) => setError(error.message));
  }} />;
  return <div className="workspace">
    <aside className="sidebar">
      <a className="brand" href="#">Rotabell<span>.</span></a>
      <nav aria-label="Workspace">{links.map(([value, name]) =>
        <a key={value} href={`#${value}`} aria-current={section === value ? "page" : undefined}>{name}</a>)}</nav>
      <div className="account"><strong>{session.displayName}</strong><a href={`/?workspace=${session.organizationId}`}>Workspace sign-in link</a>
        <small><a href="/terms">Terms</a>{" · "}<a href="/privacy">Privacy</a>{" · "}<a href="/docs/">Docs</a></small>
        <button onClick={signOut}>Sign out</button></div>
    </aside>
    <main className="content">
      {error && <p role="alert" className="error">{error}</p>}
      {!dashboard ? <p role="status">Loading workspace…</p> : incidentId
        ? <IncidentDetail key={incidentId} id={incidentId} api={client} dashboard={dashboard} />
        : section === "incidents" ? <><header className="page-header"><h1>Incidents</h1></header><section className="panel"><IncidentList dashboard={dashboard} /></section></>
        : section === "schedules" && editors ? <Schedules {...editors} />
        : section === "policies" && editors ? <Policies {...editors} />
        : section === "services" && editors ? <Services {...editors} />
        : section === "people" && editors ? <People {...editors} session={session} />
        : section === "billing" && dashboard.plan ? <Billing api={client} dashboard={dashboard} admin={editable} />
        : <Overview dashboard={dashboard} />}
    </main>
  </div>;
}

function App() {
  const [boot, setBoot] = useState<Boot | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { void request<Boot>("/api/v1/session").then(setBoot).catch((error: Error) => setError(error.message)); }, []);
  if (!boot) return <main className="auth-wrap"><p role={error ? "alert" : "status"}>{error || "Loading Rotabell…"}</p></main>;
  const onSession = (session: BrowserSession) => setBoot({ ...boot, needsSetup: false, session });
  const token = new URLSearchParams(location.hash.slice(1)).get("verify-email");
  if (boot.signupAvailable && (token || (!boot.session && new URLSearchParams(location.search).has("signup")))) {
    return <HostedSignup token={token} onSession={onSession} />;
  }
  if (!boot.session) return <Auth setup={boot.needsSetup} setupTokenRequired={boot.setupTokenRequired} signupAvailable={boot.signupAvailable} onSession={onSession} />;
  const { session } = boot;
  return <Workspace session={session} signOut={() => { void request("/api/v1/session", "DELETE", undefined, session.csrf)
    .then(() => setBoot({ ...boot, needsSetup: false, session: null })).catch((error: Error) => setError(error.message)); }} />;
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
if (isSecureContext && "serviceWorker" in navigator) void navigator.serviceWorker.register("/sw.js").catch(() => undefined);

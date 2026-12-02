// SPDX-License-Identifier: AGPL-3.0-only

import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { request } from "./api.js";
import type { Api, BrowserSession, Dashboard, Incident } from "./api.js";

export function Onboarding({ session, dashboard, api, finish }: { session: BrowserSession; dashboard: Dashboard; api: Api; finish: () => void }) {
  const [step, setStep] = useState(0);
  const [link, setLink] = useState<{ code: string; url: string } | null>(null);
  const [service, setService] = useState(dashboard.services[0]);
  const [policyId, setPolicyId] = useState<string>();
  const [webhook, setWebhook] = useState("");
  const [incidentId, setIncidentId] = useState("");
  const [state, setState] = useState<"waiting" | "sent" | "failed">("waiting");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [eventId] = useState(() => `onboarding-${crypto.randomUUID()}`);
  const [occurredAt] = useState(() => new Date().toISOString());
  const contacts = `/users/${session.userId}/contacts`;
  const teamId = dashboard.teams[0]?.id;

  useEffect(() => {
    if (!incidentId || state === "sent") return;
    const check = () => { void api<Incident>(`/incidents/${incidentId}`).then((incident) => {
      if (incident.timeline.some(({ kind }) => kind === "notification_sent")) setState("sent");
      else if (incident.timeline.some(({ kind }) => kind === "delivery_failed")) setState("failed");
    }).catch((error: Error) => setError(error.message)); };
    check();
    const timer = setInterval(check, 1_000);
    return () => clearInterval(timer);
  }, [api, incidentId, state]);

  async function run(work: () => Promise<void>) {
    setPending(true);
    setError("");
    try { await work(); } catch (error) { setError((error as Error).message); }
    finally { setPending(false); }
  }
  function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const destination = String(new FormData(event.currentTarget).get("chatId") ?? "").trim();
    void run(async () => { await api(contacts, "POST", { channel: "telegram", destination }); setStep(1); });
  }
  function provision(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get("serviceName") ?? "");
    void run(async () => {
      if (!teamId) throw new Error("Create a team before adding a service.");
      let selected = service;
      if (!selected) {
        const team = `/teams/${teamId}`;
        let currentPolicy = policyId;
        if (!currentPolicy) {
          const target = { userId: session.userId };
          const { id } = await api<{ id: string }>(`${team}/policies`, "POST", { name: `${name} page policy`,
            steps: [{ delaySeconds: 300, targets: [target] }], fallback: [target] });
          currentPolicy = id;
          setPolicyId(id);
        }
        const { id } = await api<{ id: string }>(`${team}/services`, "POST", { name, policyId: currentPolicy });
        selected = { id, name, teamId, policyId: currentPolicy };
        setService(selected);
      }
      const { path } = await api<{ path: string }>(`/services/${selected.id}/integrations`, "POST", { name: "Generic webhook" });
      setWebhook(path);
      setStep(2);
    });
  }
  async function sendTest() {
    const result = await request<{ events: { incidentId: string | null }[] }>(webhook, "POST", {
      eventId, dedupKey: eventId, kind: "triggered", title: "Rotabell onboarding test", occurredAt,
    });
    const id = result.events[0]?.incidentId;
    if (!id) throw new Error("The test did not create an incident.");
    setIncidentId(id);
  }

  return <main className="auth-wrap"><section className="auth-card wizard">
    <a className="brand" href="#" onClick={finish}>Rotabell<span>.</span></a>
    <ol className="steps" aria-label="Setup progress">{["Telegram", "Service", "Test alert"].map((label, index) =>
      <li key={label} aria-current={index === step ? "step" : undefined}>{label}</li>)}</ol>
    {step === 0 && <>
      <h1>Connect Telegram</h1>
      {dashboard.browser.telegramConfigured ? <>
        <p>Start your bot in a private chat, then connect it here.</p>
        {link ? <div className="actions"><a href={link.url} target="_blank" rel="noreferrer">Open Telegram</a>
          <button disabled={pending} onClick={() => void run(async () => { await api(`${contacts}/telegram-link/confirm`, "POST", { code: link.code }); setStep(1); })}>Check connection</button></div>
          : <div className="actions"><button className="primary" disabled={pending} onClick={() => void run(async () => {
            setLink(await api<{ code: string; url: string }>(`${contacts}/telegram-link`, "POST"));
          })}>Get a Telegram link</button></div>}
        <form className="stack" onSubmit={connect}>
          <label>Or enter a Telegram chat ID<input required name="chatId" pattern="-?[1-9][0-9]{0,16}" autoComplete="off" /></label>
          <button disabled={pending}>Save chat ID</button>
        </form>
      </> : <p>Set the bot token in <code>ROTABELL_TELEGRAM_BOT_TOKEN</code> to send Telegram pages.</p>}
      <button className="quiet" disabled={pending} onClick={() => { setError(""); setStep(1); }}>Continue to service</button>
    </>}
    {step === 1 && <>
      <h1>Add a service</h1>
      <form className="stack" onSubmit={provision}>
        <label>Service name<input required name="serviceName" defaultValue={service?.name} readOnly={!!service} maxLength={170} /></label>
        <button className="primary" disabled={pending}>Create webhook</button>
      </form>
    </>}
    {step === 2 && <>
      <h1>Send a test alert</h1>
      <label>Webhook URL<input readOnly value={location.origin + webhook} onClick={(event) => event.currentTarget.select()} /></label>
      <div className="actions">
        <button disabled={pending} onClick={() => void run(async () => { await navigator.clipboard.writeText(location.origin + webhook); setCopied(true); })}>{copied ? "Copied" : "Copy URL"}</button>
        {!incidentId && <button className="primary" disabled={pending} onClick={() => void run(sendTest)}>Send test alert</button>}
      </div>
      {incidentId && <>
        <p role="status">{state === "sent" ? "Test page delivered." : state === "failed" ? "The incident was created. Check its delivery attempts." : "Incident created. Waiting for delivery…"}</p>
        <div className="actions"><a href={`#incidents/${incidentId}`} onClick={finish}>Open test incident</a>
          <button className="primary" disabled={pending} onClick={() => void run(async () => { await api(`/incidents/${incidentId}/acknowledge`, "POST"); finish(); })}>Acknowledge test</button></div>
      </>}
    </>}
    {error && <p className="error" role="alert">{error}</p>}
    <button className="quiet" disabled={pending} onClick={finish}>Open dashboard</button>
  </section></main>;
}

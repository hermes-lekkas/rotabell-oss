// SPDX-License-Identifier: AGPL-3.0-only

import { useState } from "react";
import type { FormEvent } from "react";
import { supportedCountries } from "../src/channels/phone-pricing.js";
import type { BrowserSession, Dashboard } from "./api.js";
import { ChoiceInput, Feedback, useSave } from "./editors.js";
import type { EditorProps } from "./editors.js";
import { Badge } from "./incidents.js";

const choicesFor = (items: { id: string; name: string }[]) => items.map(({ id, name }) => ({ id, label: name }));

function ServiceForm({ dashboard, api, refresh, service }: EditorProps & { service?: Dashboard["services"][number] }) {
  const [teamId, setTeamId] = useState(service?.teamId ?? dashboard.teams[0]?.id ?? "");
  const [policyId, setPolicyId] = useState(service?.policyId ?? "");
  const save = useSave(refresh);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = new FormData(event.currentTarget).get("name");
    void save.save(async () => { await api(`/teams/${teamId}/services${service ? `/${service.id}` : ""}`, service ? "PUT" : "POST", { name, policyId }); });
  }
  return <form className="stack" onSubmit={submit}>
    <div className="field-grid"><label>Service name<input name="name" maxLength={200} required defaultValue={service?.name} /></label>
      {!service && <label>Team<ChoiceInput choices={choicesFor(dashboard.teams)} value={teamId} change={setTeamId} /></label>}
      <label>Escalation policy<ChoiceInput choices={choicesFor(dashboard.policies)} value={policyId} change={setPolicyId} /></label></div>
    <button className="primary align-start" disabled={save.busy || !teamId || !policyId}>Save service</button><Feedback {...save} />
  </form>;
}

function ServiceCard({ service, ...props }: EditorProps & { service: Dashboard["services"][number] }) {
  const [secret, setSecret] = useState("");
  const save = useSave(props.refresh);
  const integrations = `/services/${service.id}/integrations`;
  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    void save.save(async () => { setSecret((await props.api<{ path: string }>(integrations, "POST", fields)).path); }, "Webhook created");
  }
  function send() {
    void save.save(async () => {
      const key = `test-${crypto.randomUUID()}`;
      const result = await props.api<{ incidentId: string }>(`/services/${service.id}/events`, "POST", {
        eventId: key, dedupKey: key, kind: "triggered", title: "Rotabell test alert", occurredAt: new Date().toISOString(),
      });
      location.hash = `incidents/${result.incidentId}`;
    }, "Test incident created");
  }
  return <section className="panel">
    <div className="section-heading"><div><h2>{service.name}</h2><p>{props.dashboard.policies.find(({ id }) => id === service.policyId)?.name}</p></div>
      {props.editable && <button onClick={send} disabled={save.busy}>Send test alert</button>}</div>
    {props.editable && <details><summary>Edit service</summary><ServiceForm {...props} service={service} /></details>}
    <div className="subsection"><h3>Webhook keys</h3>
      <ul className="rows">{props.dashboard.integrations.filter(({ serviceId }) => serviceId === service.id).map((key) => <li className="row" key={key.id}>
        <span className="row-title"><strong>{key.name}</strong><small>{key.provider}</small></span><Badge state={key.revoked ? "revoked" : "active"} />
        {props.editable && !key.revoked && <button disabled={save.busy} onClick={() => {
          if (confirm(`Revoke the ${key.name} webhook key?`)) void save.save(async () => { await props.api(`${integrations}/${key.id}`, "DELETE"); setSecret(""); }, "Key revoked");
        }}>Revoke</button>}
      </li>)}</ul>
      {props.editable && <form className="stack" onSubmit={add}><div className="field-grid">
        <label>Webhook name<input required name="name" maxLength={200} /></label>
        <label>Payload format<select name="provider"><option value="generic">Generic</option><option value="alertmanager">Alertmanager</option>
          <option value="grafana">Grafana</option><option value="uptime-kuma">Uptime Kuma</option></select></label>
      </div><button className="align-start" disabled={save.busy}>Create webhook key</button></form>}
      {secret && <div className="subsection"><label>Webhook URL<input readOnly value={location.origin + secret} onClick={(event) => event.currentTarget.select()} /></label>
        <button className="align-start" type="button" onClick={() => void save.save(async () => { await navigator.clipboard.writeText(location.origin + secret); }, "URL copied")}>Copy webhook URL</button>
      </div>}
    </div><Feedback {...save} />
  </section>;
}

export function Services(props: EditorProps) {
  return <><header className="page-header"><h1>Services</h1></header>
    {props.dashboard.services.map((service) => <ServiceCard key={service.id} {...props} service={service} />)}
    {props.editable && <section className="panel"><h2>New service</h2><ServiceForm {...props} /></section>}
  </>;
}

function ContactSettings({ api, dashboard, refresh, person, own }: EditorProps & { person: Dashboard["users"][number]; own: boolean }) {
  const save = useSave(refresh);
  const [channel, setChannel] = useState("telegram");
  const [phoneCountry, setPhoneCountry] = useState("US");
  const [phoneInput, setPhoneInput] = useState("");
  const [verificationId, setVerificationId] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const path = `/users/${person.id}/contacts`;
  const contacts = dashboard.contacts.filter(({ userId }) => userId === person.id);
  const phoneAllowed = !dashboard.plan || dashboard.plan === "pro";
  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    void save.save(async () => {
      await api(path, "POST", { channel, destination: fields.get("destination"), priority: Number(fields.get("priority")) });
      form.reset();
    });
  }
  function startPhoneVerify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void save.save(async () => {
      const result = await api<{ verificationId: string }>(`/users/${person.id}/phone/verify/start`, "POST", {
        phone: phoneInput, countryCode: phoneCountry,
      });
      setVerificationId(result.verificationId);
    }, "Verification SMS sent");
  }
  function confirmPhoneVerify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void save.save(async () => {
      await api(`/users/${person.id}/phone/verify/confirm`, "POST", {
        verificationId, code: otpCode.trim(), channels: ["sms", "voice"], priority: 0,
      });
      setVerificationId("");
      setOtpCode("");
      setPhoneInput("");
    }, "Phone verified for SMS and calls");
  }
  function enablePush() {
    void save.save(async () => {
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !isSecureContext) throw new Error("This browser cannot receive web push here.");
      if (await Notification.requestPermission() !== "granted") throw new Error("Allow notifications in your browser and try again.");
      await navigator.serviceWorker.register("/sw.js");
      const registration = await navigator.serviceWorker.ready;
      const key = (dashboard.browser.vapidPublicKey ?? "").replaceAll("-", "+").replaceAll("_", "/");
      const applicationServerKey = Uint8Array.from(atob(key), (char) => char.charCodeAt(0));
      const subscription = await registration.pushManager.getSubscription()
        ?? await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
      await api(path, "POST", { channel: "web-push", destination: JSON.stringify(subscription.toJSON()), priority: 10 });
    }, "Browser push enabled");
  }
  return <details><summary>Notification settings</summary>
    {contacts.map((contact) => <form className="inline-field" key={contact.id} onSubmit={(event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      void save.save(async () => { await api(`${path}/${contact.id}`, "PUT", { priority: Number(fields.get("priority")), enabled: fields.has("enabled") }); });
    }}><div className="field-grid"><span><strong>{contact.channel}</strong><small>{contact.destination ?? "Configured"}</small></span>
      <label>Priority<input type="number" min="0" max="65535" name="priority" defaultValue={contact.priority} required /></label>
      <label className="switch"><input type="checkbox" name="enabled" defaultChecked={contact.enabled} />Enabled</label></div><button disabled={save.busy}>Save</button></form>)}
    <form className="stack" onSubmit={add}><div className="field-grid">
      <label>Channel<select value={channel} onChange={(event) => setChannel(event.currentTarget.value)}>
        <option value="telegram">Telegram</option><option value="email">Email</option><option value="slack">Slack</option><option value="discord">Discord</option>
      </select></label>
      <label>{channel === "telegram" ? "Chat ID" : channel === "email" ? "Email address" : "Webhook URL"}
        <input required name="destination" maxLength={4096} type={channel === "email" ? "email" : channel === "telegram" ? "text" : "password"} autoComplete="off" />
      </label><label>Priority<input required name="priority" type="number" min="0" max="65535" defaultValue={0} /></label>
    </div><button className="align-start" disabled={save.busy}>Add contact</button></form>
    {own && dashboard.browser.vapidPublicKey && <div className="actions"><button disabled={save.busy} onClick={enablePush}>Enable push on this browser</button></div>}
    <div className="subsection">
      <h3>Phone calls &amp; SMS</h3>
      {!phoneAllowed ? (
        <p>Phone calls and SMS paging are available on the <strong>Pro</strong> plan (500 monthly credits included). <a href="#billing">Upgrade to Pro</a></p>
      ) : !dashboard.browser.twilioConfigured ? (
        <p className="empty">Phone and SMS delivery is enabled on Pro once Twilio is connected.</p>
      ) : !verificationId ? (
        <form className="stack" onSubmit={startPhoneVerify}><div className="field-grid">
          <label>Country<select value={phoneCountry} onChange={(event) => setPhoneCountry(event.currentTarget.value)}>
            {supportedCountries.map((country) => <option key={country.code} value={country.code}>{country.name} ({country.dialCode})</option>)}
          </select></label>
          <label>Phone number (E.164)<input required value={phoneInput} onChange={(event) => setPhoneInput(event.currentTarget.value)}
            placeholder="+306912345678" maxLength={32} /></label>
        </div><button className="align-start" disabled={save.busy}>Send verification SMS</button></form>
      ) : (
        <form className="stack" onSubmit={confirmPhoneVerify}>
          <label>6-digit code<input required value={otpCode} onChange={(event) => setOtpCode(event.currentTarget.value)}
            pattern="\d{6}" maxLength={6} autoComplete="one-time-code" /></label>
          <div className="actions">
            <button className="primary" disabled={save.busy}>Verify phone</button>
            <button type="button" disabled={save.busy} onClick={() => setVerificationId("")}>Cancel</button>
          </div>
        </form>
      )}
    </div>
    <Feedback {...save} />
  </details>;
}

export function People({ session, ...props }: EditorProps & { session: BrowserSession }) {
  const save = useSave(props.refresh);
  const [teamId, setTeamId] = useState(props.dashboard.teams[0]?.id ?? "");
  return <><header className="page-header"><h1>People &amp; teams</h1></header>
    <section className="panel"><h2>Teams</h2><ul className="rows">{props.dashboard.teams.map((team) => <li className="row" key={team.id}>{team.name}</li>)}</ul>
      {props.editable && <form className="inline-field" onSubmit={(event) => {
        event.preventDefault(); const form = event.currentTarget; const name = new FormData(form).get("name");
        void save.save(async () => { await props.api("/teams", "POST", { name }); form.reset(); }, "Team added");
      }}><label>Team name<input name="name" maxLength={200} required /></label><button disabled={save.busy}>Add team</button></form>}
    </section>
    {props.dashboard.users.map((person) => <section key={person.id} className="panel"><div className="section-heading"><h2>{person.displayName}</h2><Badge state={person.role} /></div><p>{person.email}</p>
      {(props.editable || person.id === session.userId) && <ContactSettings {...props} person={person} own={person.id === session.userId} />}
    </section>)}
    {props.editable && <section className="panel"><h2>Add a person</h2><form className="stack" onSubmit={(event) => {
      event.preventDefault(); const form = event.currentTarget; const fields = Object.fromEntries(new FormData(form));
      void save.save(async () => { await props.api("/users", "POST", { ...fields, teamId: teamId || undefined, password: fields.password || undefined }); form.reset(); }, "Person added");
    }}><div className="field-grid"><label>Full name<input name="displayName" required maxLength={200} /></label>
      <label>Email<input name="email" required type="email" maxLength={254} /></label>
      <label>Initial password<input name="password" type="password" minLength={12} maxLength={128} autoComplete="new-password" /></label>
      <label>Team<ChoiceInput choices={choicesFor(props.dashboard.teams)} value={teamId} change={setTeamId} /></label>
      <label>Role<select name="role"><option value="member">Member</option><option value="admin">Admin</option></select></label>
    </div><button className="primary align-start" disabled={save.busy}>Add person</button></form></section>}
    <Feedback {...save} />
  </>;
}

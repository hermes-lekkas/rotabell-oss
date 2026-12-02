// SPDX-License-Identifier: AGPL-3.0-only

import { useState } from "react";
import type { FormEvent } from "react";
import { readableTime } from "./api.js";
import type { Api, Dashboard } from "./api.js";
import type { RotationLayer } from "../src/engine/schedule.js";

export interface EditorProps { dashboard: Dashboard; api: Api; refresh: () => Promise<void>; editable: boolean }
export type Choice = { id: string; label: string };

export function useSave(refresh: () => Promise<void>) {
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return { message, error, busy, save: async (operation: () => Promise<void>, success = "Saved") => {
    setBusy(true); setError(""); setMessage("");
    try { await operation(); await refresh(); setMessage(success); }
    catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  } };
}

export function Feedback({ error, message }: { error: string; message: string }) {
  return <>{error && <p className="error" role="alert">{error}</p>}{message && <p className="success" role="status">{message}</p>}</>;
}

export function ChoiceInput({ choices, value, change, name }: { choices: Choice[]; value?: string; change?: (value: string) => void; name?: string }) {
  return <select name={name} value={value} required onChange={change && ((event) => change(event.currentTarget.value))}>
    <option value="" disabled>Choose an option</option>{choices.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
  </select>;
}

function Sequence({ values, choices, update, member }: { values: string[]; choices: Choice[]; update: (ids: string[]) => void; member: string }) {
  return <div className="stack">
    {values.map((id, index) => <div className="inline-field" key={index}><label>{member} {index + 1}
      <ChoiceInput choices={choices} value={id} change={(value) => update(values.map((old, i) => i === index ? value : old))} />
    </label><button type="button" disabled={values.length < 2} onClick={() => update(values.filter((_, i) => i !== index))}>Remove</button></div>)}
    <button className="align-start" type="button" onClick={() => update([...values, ""])}>Add {member.toLowerCase()}</button>
  </div>;
}

const people = (dashboard: Dashboard) => dashboard.users.map((user) => ({ id: user.id, label: user.displayName }));
const teams = (dashboard: Dashboard) => dashboard.teams.map((team) => ({ id: team.id, label: team.name }));
const blankLayer = (): RotationLayer => ({ startDate: new Date().toISOString().slice(0, 10), handoffTime: "09:00", shiftDays: 7, users: [""] });

function RotationForm({ dashboard, api, refresh, current }: EditorProps & { current?: Dashboard["schedules"][number] }) {
  const [layers, setLayers] = useState(current?.layers ?? [blankLayer()]);
  const [teamId, setTeamId] = useState(current?.teamId ?? dashboard.teams[0]?.id ?? "");
  const save = useSave(refresh);
  const change = (index: number, patch: Partial<RotationLayer>) => setLayers(layers.map((layer, i) => i === index ? { ...layer, ...patch } : layer));
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = Object.fromEntries(new FormData(event.currentTarget));
    void save.save(async () => { await api(`/teams/${teamId}/schedules${current ? `/${current.id}` : ""}`, current ? "PUT" : "POST", { ...form, layers }); });
  }
  return <form className="stack" onSubmit={submit}>
    {!current && <label>Team<ChoiceInput choices={teams(dashboard)} value={teamId} change={setTeamId} /></label>}
    <div className="field-grid"><label>Schedule name<input required name="name" defaultValue={current?.name} maxLength={200} /></label>
      <label>IANA timezone<input required name="timezone" defaultValue={current?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone} /></label></div>
    {layers.map((layer, index) => <fieldset className="stack" key={index}>
      <legend>Layer {index + 1}</legend>
      <div className="field-grid"><label>Start date<input type="date" required value={layer.startDate} onChange={(event) => change(index, { startDate: event.currentTarget.value })} /></label>
        <label>Local handoff<input type="time" step="1" required value={layer.handoffTime} onChange={(event) => change(index, { handoffTime: event.currentTarget.value })} /></label>
        <label>Days per shift<input type="number" min="1" max="366" required value={layer.shiftDays || ""} onChange={(event) => change(index, { shiftDays: Number(event.currentTarget.value) })} /></label></div>
      <Sequence member="Responder" choices={people(dashboard)} values={layer.users} update={(users) => change(index, { users })} />
      {layers.length > 1 && <button className="align-start" type="button" onClick={() => setLayers(layers.filter((_, i) => i !== index))}>Remove layer</button>}
    </fieldset>)}
    <div className="actions"><button type="button" onClick={() => setLayers([...layers, blankLayer()])}>Add layer</button><button className="primary" disabled={save.busy || !teamId}>Save schedule</button></div>
    <Feedback {...save} />
  </form>;
}

function Overrides({ scheduleId, dashboard, api, refresh, editable }: EditorProps & { scheduleId: string }) {
  const save = useSave(refresh);
  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void save.save(async () => {
      await api(`/schedules/${scheduleId}/overrides`, "POST", { userId: fields.get("userId"),
        start: new Date(String(fields.get("start"))).toISOString(), end: new Date(String(fields.get("end"))).toISOString() });
    });
  }
  return <section className="subsection"><h3>Overrides</h3>
    <ul className="rows">{dashboard.overrides.filter((override) => override.scheduleId === scheduleId).map((override) => <li className="row" key={override.id}>
      <span className="row-title"><strong>{people(dashboard).find(({ id }) => id === override.userId)?.label}</strong><small>{readableTime(override.start)} – {readableTime(override.end)}</small></span>
      {editable && <button disabled={save.busy} onClick={() => void save.save(async () => { await api(`/schedules/${scheduleId}/overrides/${override.id}`, "DELETE"); }, "Override removed")}>Remove override</button>}
    </li>)}</ul>
    {editable && <form className="stack" onSubmit={add}><div className="field-grid">
      <label>Substitute<ChoiceInput choices={people(dashboard)} name="userId" /></label>
      <label>Starts in your timezone<input type="datetime-local" name="start" required /></label>
      <label>Ends in your timezone<input type="datetime-local" name="end" required /></label>
    </div><button className="align-start" disabled={save.busy}>Add override</button></form>}
    <Feedback {...save} />
  </section>;
}

export function Schedules(props: EditorProps) {
  return <><header className="page-header"><h1>Schedules</h1></header>
    {props.dashboard.schedules.map((schedule) => <section className="panel" key={schedule.id}>
      <h2>{schedule.name}</h2><p>{schedule.timezone} · {schedule.userIds?.map((id) => people(props.dashboard).find((p) => p.id === id)?.label).join(", ") || "Nobody on call"}</p>
      {props.editable && <details><summary>Edit schedule</summary><RotationForm {...props} current={schedule} /></details>}
      <Overrides {...props} scheduleId={schedule.id} />
    </section>)}
    {props.editable && <section className="panel"><h2>New schedule</h2><RotationForm {...props} /></section>}
  </>;
}

const targetId = (target: { userId: string } | { scheduleId: string }) => "userId" in target ? `user:${target.userId}` : `schedule:${target.scheduleId}`;
function targetValue(id: string) { return id.startsWith("user:") ? { userId: id.slice(5) } : { scheduleId: id.slice(9) }; }

function PolicyForm({ dashboard, api, refresh, current }: EditorProps & { current?: Dashboard["policies"][number] }) {
  const [teamId, setTeamId] = useState(current?.teamId ?? dashboard.teams[0]?.id ?? "");
  const [steps, setSteps] = useState(current?.steps.map((step) => ({ delay: step.delaySeconds, targets: step.targets.map(targetId) })) ?? [{ delay: 300, targets: [""] }]);
  const [fallback, setFallback] = useState(current?.fallback?.targets.map(targetId) ?? [""]);
  const save = useSave(refresh);
  const choices = [...people(dashboard).map(({ id, label }) => ({ id: `user:${id}`, label })),
    ...dashboard.schedules.map(({ id, name }) => ({ id: `schedule:${id}`, label: `${name} (schedule)` }))];
  function change(index: number, patch: Partial<(typeof steps)[number]>) {
    setSteps(steps.map((step, i) => i === index ? { ...step, ...patch } : step));
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const timeout = Number(form.get("timeout"));
    void save.save(async () => { await api(`/teams/${teamId}/policies${current ? `/${current.id}` : ""}`, current ? "PUT" : "POST", {
      name: form.get("name"), repeat: Number(form.get("repeat")), acknowledgementTimeout: timeout || undefined,
      steps: steps.map(({ delay, targets }) => ({ delaySeconds: delay, targets: targets.map(targetValue) })), fallback: fallback.map(targetValue),
    }); });
  }
  return <form className="stack" onSubmit={submit}>
    {!current && <label>Team<ChoiceInput choices={teams(dashboard)} value={teamId} change={setTeamId} /></label>}
    <div className="field-grid"><label>Policy name<input name="name" required defaultValue={current?.name} maxLength={200} /></label>
      <label>Additional cycles<input type="number" name="repeat" min="0" max="20" defaultValue={current?.repeat ?? 0} required /></label>
      <label>Acknowledgement expiry (seconds)<input type="number" name="timeout" min="1" max="2592000" placeholder="Never" defaultValue={current?.acknowledgementTimeout ?? undefined} /></label></div>
    {steps.map((step, index) => <fieldset className="stack" key={index}><legend>Step {index + 1}</legend>
      <Sequence member="Target" choices={choices} values={step.targets} update={(targets) => change(index, { targets })} />
      <label>Wait before the next step (seconds)<input type="number" min="0" max="2592000" required value={step.delay} onChange={(event) => change(index, { delay: Number(event.currentTarget.value) })} /></label>
      {steps.length > 1 && <button type="button" className="align-start" onClick={() => setSteps(steps.filter((_, i) => i !== index))}>Remove step</button>}
    </fieldset>)}
    <button type="button" className="align-start" onClick={() => setSteps([...steps, { delay: 300, targets: [""] }])}>Add step</button>
    <fieldset className="stack"><legend>Fallback</legend><Sequence member="Target" choices={choices} values={fallback} update={setFallback} /></fieldset>
    <button className="primary align-start" disabled={save.busy || !teamId}>Save policy</button><Feedback {...save} />
  </form>;
}

export function Policies(props: EditorProps) {
  return <><header className="page-header"><h1>Policies</h1></header>
    {props.dashboard.policies.map((policy) => <section className="panel" key={policy.id}><h2>{policy.name}</h2>
      <p>{policy.steps.length} steps · {policy.repeat} additional cycles</p>
      {props.editable && <details><summary>Edit policy</summary><PolicyForm {...props} current={policy} /></details>}
    </section>)}
    {props.editable && <section className="panel"><h2>New policy</h2><PolicyForm {...props} /></section>}
  </>;
}

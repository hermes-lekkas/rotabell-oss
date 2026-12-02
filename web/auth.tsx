// SPDX-License-Identifier: AGPL-3.0-only

import { useState } from "react";
import type { FormEvent } from "react";
import { request } from "./api.js";
import type { BrowserSession } from "./api.js";

export function Auth({ setup, setupTokenRequired, signupAvailable, onSession }: {
  setup: boolean; setupTokenRequired?: boolean; signupAvailable?: boolean; onSession: (session: BrowserSession) => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    if (typeof data.organizationId === "string") {
      data.organizationId = data.organizationId.trim();
      if (!data.organizationId) delete data.organizationId;
    }
    setPending(true);
    setError("");
    try { onSession((await request<{ session: BrowserSession }>(setup ? "/api/v1/setup" : "/api/v1/session", "POST", data)).session); }
    catch (error) { setError(String((error as Error).message)); }
    finally { setPending(false); }
  }
  return <main className="auth-wrap">
    <div className="auth-card">
      <a className="brand" href="/">Rotabell<span>.</span></a>
      <h1>{setup ? "Set up Rotabell" : "Sign in"}</h1>
      <form className="stack" onSubmit={submit}>
        {setup && <>
          <label>Organization name<input required name="organizationName" maxLength={200} autoFocus /></label>
          <label>Team name<input required name="teamName" maxLength={200} /></label>
          <label>Your name<input required name="displayName" autoComplete="name" maxLength={200} /></label>
          {setupTokenRequired && <label>Setup token<input required name="setupToken" type="password" autoComplete="off" /></label>}
        </>}
        <label>Email<input required type="email" name="email" autoComplete="email" maxLength={254} autoFocus={!setup} /></label>
        <label>Password<input required name="password" type="password" minLength={12} maxLength={128}
          autoComplete={setup ? "new-password" : "current-password"} /></label>
        {!setup && <label>Workspace ID (optional)<input name="organizationId" maxLength={36}
          defaultValue={new URLSearchParams(location.search).get("workspace") ?? ""} /></label>}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" disabled={pending}>{pending ? "Working…" : setup ? "Create workspace" : "Sign in"}</button>
      </form>
      {signupAvailable && <p><a href="/?signup=1">Create a workspace</a></p>}
      <p><small><a href="/terms">Terms</a>{" · "}<a href="/privacy">Privacy</a>{" · "}<a href="/docs/">Docs</a></small></p>
    </div>
  </main>;
}

export function HostedSignup({ token, onSession }: { token: string | null; onSession: (session: BrowserSession) => void }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    setPending(true);
    setError("");
    try {
      if (token) {
        const { session } = await request<{ session: BrowserSession }>("/api/v1/signup/verify", "POST", { ...data, token });
        history.replaceState(null, "", "/");
        onSession(session);
      } else {
        await request("/api/v1/signup", "POST", data);
        setSent(true);
      }
    } catch (error) { setError((error as Error).message); }
    finally { setPending(false); }
  }
  return <main className="auth-wrap"><div className="auth-card">
    <a className="brand" href="/">Rotabell<span>.</span></a>
    <h1>{token ? "Set up your workspace" : "Create a workspace"}</h1>
    {sent ? <p role="status">Check your inbox for the verification link.</p> : <form className="stack" onSubmit={submit}>
      {token ? <>
        <label>Workspace name<input required name="organizationName" maxLength={200} autoFocus /></label>
        <label>Team name<input required name="teamName" maxLength={200} /></label>
        <label>Your name<input required name="displayName" autoComplete="name" maxLength={200} /></label>
        <label>Password<input required name="password" type="password" autoComplete="new-password" minLength={12} maxLength={128} /></label>
      </> : <label>Email<input required type="email" name="email" autoComplete="email" maxLength={254} autoFocus /></label>}
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary" disabled={pending}>{pending ? "Working…" : token ? "Create workspace" : "Send verification email"}</button>
    </form>}
    <p>{token && <><a href="/?signup=1">Request a new link</a>{" · "}</>}<a href="/">Sign in</a></p>
    <p><small><a href="/terms">Terms</a>{" · "}<a href="/privacy">Privacy</a>{" · "}<a href="/docs/">Docs</a></small></p>
  </div></main>;
}

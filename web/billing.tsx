// SPDX-License-Identifier: AGPL-3.0-only

import { useEffect, useState } from "react";
import { TOPUP_PACKS } from "../src/channels/phone-pricing.js";
import type { TopupPack } from "../src/channels/phone-pricing.js";
import type { CreditSummary } from "../src/hosting/credits.js";
import { checkoutCurrencies, prices } from "../src/hosting/catalog.js";
import type { CheckoutCurrency } from "../src/hosting/catalog.js";
import type { Api, Dashboard } from "./api.js";

type CreditsResponse = CreditSummary & { phoneEnabled: boolean; twilioConfigured: boolean };

export function Billing({ api, dashboard, admin }: { api: Api; dashboard: Dashboard; admin: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [currency, setCurrency] = useState<CheckoutCurrency>("usd");
  const [credits, setCredits] = useState<CreditsResponse | null>(null);
  const symbol = currency === "usd" ? "$" : "€";
  const plan = dashboard.plan;
  const label = plan && plan.charAt(0).toUpperCase() + plan.slice(1);

  useEffect(() => {
    void api<CreditsResponse>("/phone/credits").then(setCredits).catch(() => undefined);
  }, [api, plan]);

  async function open(path: string, payload?: object) {
    setBusy(true);
    setError("");
    try { location.assign((await api<{ url: string }>(path, "POST", payload)).url); }
    catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  }

  return <>
    <header className="page-header"><h1>Billing</h1></header>
    <section className="panel">
      <h2>{label} plan</h2>
      {admin && dashboard.browser.billingConfigured && <>
        {plan === "free" ? <div className="stack">
          <label>Currency<select value={currency} disabled={busy} onChange={(event) => setCurrency(event.currentTarget.value === "eur" ? "eur" : "usd")}>
            {checkoutCurrencies.map((code) => <option key={code} value={code}>{code.toUpperCase()}</option>)}
          </select></label>
          {(["team", "pro"] as const).map((option) => <div key={option} className="actions">
            <strong>{option === "team" ? "Team" : "Pro"}</strong>
            {(["month", "year"] as const).map((interval) => <button type="button" key={interval} disabled={busy}
              onClick={() => void open("/billing/checkout", { plan: option, interval, currency })}>{symbol}{prices[option][interval] / 100} / {interval}</button>)}
          </div>)}
        </div> : <button disabled={busy} onClick={() => void open("/billing/portal")}>Manage subscription</button>}
      </>}
      {error && <p className="error" role="alert">{error}</p>}
    </section>

    <section className="panel">
      <h2>Phone &amp; SMS credits</h2>
      {plan !== "pro" ? (
        <p>Phone calls and SMS alerts are included on the <strong>Pro</strong> plan (500 monthly credits, plus optional top-up packs).</p>
      ) : !credits ? (
        <p role="status">Loading credit report…</p>
      ) : (
        <div className="stack">
          <p><strong>{credits.remaining}</strong> of {credits.totalPool} credits remaining in {credits.month} ({credits.usedThisMonth} used · {credits.sentToday}/{credits.dailyLimit} sent today).</p>
          <p>Monthly usage: <strong>{credits.smsCount}</strong> SMS · <strong>{credits.voiceCount}</strong> voice calls · est. Twilio cost <strong>€{credits.estimatedCostEur.toFixed(2)}</strong>.</p>
          {credits.warningsSent.length > 0 && <p role="status">Credit usage warning thresholds reached: {credits.warningsSent.map((value) => `${value}%`).join(", ")}.</p>}
          {credits.byCountry.length > 0 && <ul className="rows">
            {credits.byCountry.map((row) => <li key={row.countryCode} className="row">
              <strong>{row.countryCode}</strong>
              <span>{row.smsCount} SMS · {row.voiceCount} calls · {row.creditsUsed} credits (€{row.estimatedCostEur.toFixed(2)})</span>
            </li>)}
          </ul>}
          {admin && dashboard.browser.topupConfigured && <div className="actions">
            {(Object.keys(TOPUP_PACKS) as TopupPack[]).map((pack) => (
              <button key={pack} type="button" disabled={busy} onClick={() => void open("/billing/topup", { pack, currency })}>
                Buy {TOPUP_PACKS[pack].label} ({symbol}{TOPUP_PACKS[pack].amountCents / 100})
              </button>
            ))}
          </div>}
        </div>
      )}
    </section>
  </>;
}

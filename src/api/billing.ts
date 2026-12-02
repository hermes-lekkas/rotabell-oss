// SPDX-License-Identifier: AGPL-3.0-only

import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { transact } from "../db/transaction.js";
import type { Clock } from "../engine/incidents.js";
import type { HostedPlan } from "../hosting/plans.js";
import { checkoutInput, lockBilling, planFromProducts, topupInput } from "../hosting/polar.js";
import type { BillingProvider } from "../hosting/polar.js";
import { readSession } from "./sessions.js";

export function registerBilling(app: FastifyInstance, pool: Pool, clock: Clock, path: string, billing: BillingProvider) {
  app.post<{ Params: { organizationId: string } }>(`${path}/checkout`, { bodyLimit: 2048 }, async (request, reply) => {
    const choice = checkoutInput.parse(request.body);
    const session = await readSession(pool, clock, request);
    if (!session) return reply.code(401).send({ error: "Sign in again" });
    const { organizationId, email } = session;
    const { currency } = choice;
    const product = billing.products[choice.plan][choice.interval];
    const result = await transact(pool, async (client) => {
      await lockBilling(client, organizationId);
      const { rows: [account] } = await client.query<{ plan: HostedPlan; checkout_id: string | null }>(`SELECT o.plan, c.checkout_id
        FROM organizations o LEFT JOIN billing_checkouts c ON c.organization_id = o.id WHERE o.id = $1`, [organizationId]);
      if (!account || account.plan !== "free" || planFromProducts(billing.products, await billing.activeProducts(organizationId)) !== "free") return null;
      if (account.checkout_id) {
        const checkout = await billing.getCheckout(account.checkout_id);
        if (checkout && checkout.externalCustomerId !== organizationId) throw new Error("Polar returned a checkout for another workspace");
        if (checkout?.status === "open") return checkout.productId === product && checkout.currency === currency ? checkout.url : "conflicting_checkout";
        if (checkout?.status === "confirmed") return null;
      }
      const checkout = await billing.createCheckout(organizationId, email, product, currency);
      if (checkout.externalCustomerId !== organizationId || checkout.productId !== product || checkout.currency !== currency) {
        throw new Error("Polar returned a checkout for another workspace, product or currency");
      }
      await client.query(`INSERT INTO billing_checkouts (organization_id, checkout_id) VALUES ($1, $2)
        ON CONFLICT (organization_id) DO UPDATE SET checkout_id = excluded.checkout_id`, [organizationId, checkout.id]);
      return checkout.url;
    });
    if (result === "conflicting_checkout") return reply.code(409).send({ error: "A different checkout is already open for this workspace" });
    return result ? { url: result } : reply.code(409).send({ error: "Use the billing portal for an existing subscription or a checkout still processing" });
  });
  app.post<{ Params: { organizationId: string } }>(`${path}/topup`, { bodyLimit: 2048 }, async (request, reply) => {
    const choice = topupInput.parse(request.body);
    const session = await readSession(pool, clock, request);
    if (!session) return reply.code(401).send({ error: "Sign in again" });
    if (!billing.createTopupCheckout || !billing.topups?.[choice.pack]) {
      return reply.code(404).send({ error: "Credit top-up packs are not configured" });
    }
    const { rows: [account] } = await pool.query<{ plan: HostedPlan }>("SELECT plan FROM organizations WHERE id = $1", [session.organizationId]);
    if (account?.plan !== "pro") return reply.code(403).send({ error: "Phone credit top-ups require the Pro plan" });
    const checkout = await billing.createTopupCheckout(session.organizationId, session.email, choice.pack, choice.currency);
    return { url: checkout.url };
  });
  app.post<{ Params: { organizationId: string } }>(`${path}/portal`, { bodyLimit: 2048 }, async ({ params }, reply) => {
    const url = await billing.portal(params.organizationId);
    return url ? { url } : reply.code(404).send({ error: "This workspace has no billing account yet" });
  });
}

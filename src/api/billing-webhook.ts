// SPDX-License-Identifier: AGPL-3.0-only

import { webhooks } from "@polar-sh/sdk/2026-10";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { transact } from "../db/transaction.js";
import type { Clock } from "../engine/incidents.js";
import { TOPUP_PACKS } from "../channels/phone-pricing.js";
import { grantTopupCredits } from "../hosting/credits.js";
import { lockBilling, planFromProducts } from "../hosting/polar.js";
import type { BillingProvider } from "../hosting/polar.js";
import { identifier } from "./http.js";

export async function registerBillingWebhook(app: FastifyInstance, { pool, clock, billing }: {
  pool: Pool; clock: Clock; billing: BillingProvider;
}) {
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser("application/json", { parseAs: "buffer" }, (_request, body, done) => done(null, body));
  app.post<{ Body: Buffer }>("/api/v1/billing/polar/webhook", { bodyLimit: 512 * 1024 }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const header = (name: string) => {
      const value = request.headers[name];
      return typeof value === "string" ? value : "";
    };
    const eventId = header("webhook-id");
    let event;
    try {
      event = await webhooks.validateEvent(request.body, { "webhook-id": eventId, "webhook-timestamp": header("webhook-timestamp"),
        "webhook-signature": header("webhook-signature") }, billing.webhookSecret);
    } catch (error) {
      if (error instanceof webhooks.PolarWebhookVerificationError) return reply.code(403).send({ error: "Invalid Polar signature" });
      if (error instanceof webhooks.PolarWebhookUnknownTypeError) return reply.code(204).send();
      return reply.code(400).send({ error: "Invalid Polar event" });
    }
    if (event.type === "order.paid") {
      const orderData = event.data as { customer?: { external_id?: string | null }; product_id?: string | null; organization_id?: string };
      const organization = identifier.safeParse(orderData.customer?.external_id);
      const pack = Object.entries(billing.topups ?? {}).find(([, productId]) => productId === orderData.product_id)?.[0] as keyof typeof TOPUP_PACKS | undefined;
      if (!organization.success || !pack || !eventId || eventId.length > 200) return reply.code(204).send();
      try {
        await grantTopupCredits(pool, organization.data, eventId, TOPUP_PACKS[pack].credits, clock.now());
      } catch {
        request.log.warn("Polar credit top-up recording failed");
        return reply.code(503).send({ error: "Billing reconciliation is temporarily unavailable" });
      }
      return reply.code(204).send();
    }
    if (event.type !== "customer.state_changed") return reply.code(204).send();
    const organization = identifier.safeParse(event.data?.external_id);
    if (!organization.success || event.data.organization_id !== billing.organizationId || !eventId || eventId.length > 200) {
      return reply.code(204).send();
    }
    try {
      await transact(pool, async (client) => {
        const { rows } = await client.query(`INSERT INTO billing_receipts (organization_id, event_id, received_at)
          SELECT id, $2, $3 FROM organizations WHERE id = $1 ON CONFLICT DO NOTHING RETURNING event_id`,
        [organization.data, eventId, clock.now()]);
        if (!rows.length) return;
        // Serialize reconciliation so a delayed delivery cannot overwrite a newer customer state.
        await lockBilling(client, organization.data);
        const plan = planFromProducts(billing.products, await billing.activeProducts(organization.data));
        await client.query("UPDATE organizations SET plan = $2 WHERE id = $1 AND plan <> $2", [organization.data, plan]);
      });
    } catch {
      request.log.warn("Polar plan reconciliation failed");
      return reply.code(503).send({ error: "Billing reconciliation is temporarily unavailable" });
    }
    return reply.code(204).send();
  });
}

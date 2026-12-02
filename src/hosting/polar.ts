// SPDX-License-Identifier: AGPL-3.0-only

import { PolarClientError } from "@polar-sh/sdk";
import { createPolar } from "@polar-sh/sdk/2026-10";
import type { PoolClient } from "pg";
import { z } from "zod";
import { checkoutCurrencies, prices } from "./catalog.js";
import type { CheckoutCurrency } from "./catalog.js";
import type { HostedPlan } from "./plans.js";
import { TOPUP_PACKS } from "../channels/phone-pricing.js";
import type { TopupPack } from "../channels/phone-pricing.js";

export const checkoutInput = z.object({ plan: z.enum(["team", "pro"]), interval: z.enum(["month", "year"]),
  currency: z.enum(checkoutCurrencies).default("usd") });
export const topupInput = z.object({ pack: z.enum(["topup500", "topup2000"]), currency: z.enum(checkoutCurrencies).default("usd") });
export type CheckoutChoice = z.infer<typeof checkoutInput>;
type Products = Record<CheckoutChoice["plan"], Record<CheckoutChoice["interval"], string>>;
export type TopupProducts = Partial<Record<TopupPack, string>>;
export interface Checkout {
  id: string;
  url: string;
  status: string;
  externalCustomerId: string | null;
  productId: string | null;
  currency: string;
}
export interface BillingProvider {
  organizationId: string;
  webhookSecret: string;
  products: Products;
  topups?: TopupProducts;
  activeProducts(externalCustomerId: string): Promise<string[]>;
  createCheckout(externalCustomerId: string, email: string, product: string, currency: CheckoutCurrency): Promise<Checkout>;
  createTopupCheckout?(externalCustomerId: string, email: string, pack: TopupPack, currency: CheckoutCurrency): Promise<Checkout>;
  getCheckout(id: string): Promise<Checkout | null>;
  portal(externalCustomerId: string): Promise<string | null>;
}

type PolarCheckout = Awaited<ReturnType<ReturnType<typeof createPolar>["checkouts"]["get"]>>;

const configuration = z.object({
  ROTABELL_POLAR_ACCESS_TOKEN: z.string().min(1), ROTABELL_POLAR_WEBHOOK_SECRET: z.string().min(16),
  ROTABELL_POLAR_ENVIRONMENT: z.enum(["sandbox", "production"]).default("sandbox"),
  ROTABELL_POLAR_ORGANIZATION_ID: z.uuid(), ROTABELL_POLAR_TEAM_MONTH: z.uuid(), ROTABELL_POLAR_TEAM_YEAR: z.uuid(),
  ROTABELL_POLAR_PRO_MONTH: z.uuid(), ROTABELL_POLAR_PRO_YEAR: z.uuid(),
  ROTABELL_POLAR_TOPUP_500: z.uuid().optional(), ROTABELL_POLAR_TOPUP_2000: z.uuid().optional(),
});

export function planFromProducts(products: Products, active: string[]): HostedPlan {
  if (Object.values(products.pro).some((id) => active.includes(id))) return "pro";
  if (Object.values(products.team).some((id) => active.includes(id))) return "team";
  return "free";
}

export async function lockBilling(client: PoolClient, organizationId: string) {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`rotabell-billing:${organizationId}`]);
}

async function ifFound<T>(operation: () => Promise<T>) {
  try { return await operation(); }
  catch (error) {
    if (error instanceof PolarClientError && error.statusCode === 404) return null;
    throw error;
  }
}

function verifiedUrl(value: string) {
  const url = URL.parse(value);
  if (url?.protocol !== "https:" || url.username || url.password) throw new Error("Polar returned an invalid URL");
  return url.href;
}

function readCheckout(checkout: PolarCheckout): Checkout {
  return { id: checkout.id, url: verifiedUrl(checkout.url), status: checkout.status, externalCustomerId: checkout.external_customer_id,
    productId: checkout.product_id ?? (checkout.products.length === 1 ? checkout.products[0]?.id ?? null : null), currency: checkout.currency };
}

export function configuredPolar(env: NodeJS.ProcessEnv, origin?: string): BillingProvider | undefined {
  if (!env.ROTABELL_POLAR_ACCESS_TOKEN) return;
  const parsed = configuration.safeParse(env);
  if (!parsed.success || !origin) throw new Error("Configure the Polar organization, signing secret, products and public URL");
  const config = parsed.data;
  const products = { team: { month: config.ROTABELL_POLAR_TEAM_MONTH, year: config.ROTABELL_POLAR_TEAM_YEAR },
    pro: { month: config.ROTABELL_POLAR_PRO_MONTH, year: config.ROTABELL_POLAR_PRO_YEAR } };
  const topups: TopupProducts = {
    ...(config.ROTABELL_POLAR_TOPUP_500 ? { topup500: config.ROTABELL_POLAR_TOPUP_500 } : {}),
    ...(config.ROTABELL_POLAR_TOPUP_2000 ? { topup2000: config.ROTABELL_POLAR_TOPUP_2000 } : {}),
  };
  if (new Set([...Object.values(products.team), ...Object.values(products.pro)]).size !== 4) {
    throw new Error("Configure a distinct Polar product for each plan and interval");
  }
  const sdk = createPolar({ accessToken: config.ROTABELL_POLAR_ACCESS_TOKEN, organizationId: config.ROTABELL_POLAR_ORGANIZATION_ID,
    environment: config.ROTABELL_POLAR_ENVIRONMENT, timeout: 8 });
  const returnUrl = new URL("/#billing", origin).href;
  return {
    organizationId: config.ROTABELL_POLAR_ORGANIZATION_ID, webhookSecret: config.ROTABELL_POLAR_WEBHOOK_SECRET, products,
    ...(Object.keys(topups).length ? { topups } : {}),
    async activeProducts(externalCustomerId) {
      const state = await ifFound(() => sdk.customers.getStateExternal(externalCustomerId));
      if (state && (state.external_id !== externalCustomerId || state.organization_id !== config.ROTABELL_POLAR_ORGANIZATION_ID)) {
        throw new Error("Polar returned a customer outside the configured workspace");
      }
      return state?.active_subscriptions.map(({ product_id }) => product_id) ?? [];
    },
    async createCheckout(externalCustomerId, email, product, currency) {
      const catalog = await sdk.products.get(product);
      const plan = planFromProducts(products, [product]);
      const interval = catalog.recurring_interval;
      const currentPrices = catalog.prices.filter((price) => !price.is_archived && price.price_currency === currency);
      if (catalog.organization_id !== config.ROTABELL_POLAR_ORGANIZATION_ID || catalog.is_archived || plan === "free"
        || (interval !== "month" && interval !== "year") || products[plan][interval] !== product || catalog.recurring_interval_count !== 1
        || currentPrices.length !== 1 || !currentPrices.some((price) => price.amount_type === "fixed" && price.price_amount === prices[plan][interval])) {
        throw new Error("Polar catalog price does not match the hosted plan");
      }
      const checkout = await sdk.checkouts.create({ products: [product], external_customer_id: externalCustomerId, customer_email: email,
        currency, allow_trial: false, success_url: returnUrl, return_url: returnUrl });
      return readCheckout(checkout);
    },
    async createTopupCheckout(externalCustomerId, email, pack, currency) {
      const product = topups[pack];
      if (!product) throw new Error("This credit top-up pack is not configured");
      const catalog = await sdk.products.get(product);
      const currentPrices = catalog.prices.filter((price) => !price.is_archived && price.price_currency === currency);
      if (catalog.organization_id !== config.ROTABELL_POLAR_ORGANIZATION_ID || catalog.is_archived || catalog.recurring_interval !== null
        || currentPrices.length !== 1 || !currentPrices.some((price) => price.amount_type === "fixed" && price.price_amount === TOPUP_PACKS[pack].amountCents)) {
        throw new Error("Polar top-up catalog price does not match the configured pack");
      }
      const checkout = await sdk.checkouts.create({ products: [product], external_customer_id: externalCustomerId, customer_email: email,
        currency, allow_trial: false, success_url: returnUrl, return_url: returnUrl });
      return readCheckout(checkout);
    },
    async getCheckout(id) {
      const checkout = await ifFound(() => sdk.checkouts.get(id));
      return checkout ? readCheckout(checkout) : null;
    },
    async portal(externalCustomerId) {
      const session = await ifFound(() => sdk.customerSessions.create({ external_customer_id: externalCustomerId, return_url: returnUrl }));
      if (session && session.customer.external_id !== externalCustomerId) throw new Error("Polar returned a portal for another workspace");
      return session ? verifiedUrl(session.customer_portal_url) : null;
    },
  };
}

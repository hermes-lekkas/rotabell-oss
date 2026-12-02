// SPDX-License-Identifier: AGPL-3.0-only

import type { Pool, PoolClient } from "pg";
import {
  DEFAULT_DAILY_PHONE_LIMIT,
  MONTHLY_PRO_CREDITS,
  crossedWarningThresholds,
  periodMonth,
  phoneCharge,
} from "../channels/phone-pricing.js";
import type { CountryPricing, PhoneChannel, WarningThreshold } from "../channels/phone-pricing.js";
import type { PhoneAuthorization } from "../channels/twilio.js";
import { transact } from "../db/transaction.js";
import type { DeliveryMessage } from "../engine/delivery.js";
import type { Clock } from "../engine/incidents.js";
import type { HostedPlan } from "./plans.js";

export interface CreditSummary {
  plan: HostedPlan | null;
  month: string;
  monthlyAllowance: number;
  topupRemaining: number;
  totalPool: number;
  usedThisMonth: number;
  remaining: number;
  dailyLimit: number;
  sentToday: number;
  warningsSent: WarningThreshold[];
  smsCount: number;
  voiceCount: number;
  estimatedCostEur: number;
  byCountry: { countryCode: string; smsCount: number; voiceCount: number; creditsUsed: number; estimatedCostEur: number }[];
}

export interface CreditAlertHook {
  onOrgWarning?: (organizationId: string, threshold: WarningThreshold, summary: { used: number; pool: number; remaining: number; month: string }) => Promise<void>;
  onMonthlySpendExceeded?: (month: string, totalCostEur: number, thresholdEur: number) => Promise<void>;
  monthlySpendAlertEur?: number;
  dailyLimit?: number;
}

async function lockPhoneAccount(client: PoolClient, organizationId: string) {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`rotabell-phone:${organizationId}`]);
}

export async function ensureMonthlyProGrant(client: PoolClient, organizationId: string, plan: HostedPlan | null, now: Date) {
  if (plan !== "pro") return;
  const month = periodMonth(now);
  await client.query(`INSERT INTO phone_credit_grants (organization_id, source, reference_id, credits, period_month, created_at)
    VALUES ($1, 'monthly_pro', $2, $3, $2, $4) ON CONFLICT (organization_id, source, reference_id) DO NOTHING`,
  [organizationId, month, MONTHLY_PRO_CREDITS, now]);
}

export async function grantTopupCredits(pool: Pool, organizationId: string, referenceId: string, credits: number, now: Date): Promise<boolean> {
  const { rowCount } = await pool.query(`INSERT INTO phone_credit_grants (organization_id, source, reference_id, credits, period_month, created_at)
    VALUES ($1, 'topup', $2, $3, NULL, $4) ON CONFLICT (organization_id, source, reference_id) DO NOTHING`,
  [organizationId, referenceId, credits, now]);
  return (rowCount ?? 0) > 0;
}

async function computeSummary(client: PoolClient, organizationId: string, now: Date, hosted: boolean, dailyLimit: number): Promise<CreditSummary> {
  const month = periodMonth(now);
  const { rows: [org] } = await client.query<{ plan: HostedPlan }>("SELECT plan FROM organizations WHERE id = $1", [organizationId]);
  const plan = hosted ? (org?.plan ?? "free") : null;
  if (hosted) await ensureMonthlyProGrant(client, organizationId, plan, now);

  const { rows: [grants] } = await client.query<{ monthly: number; topups: number }>(`
    SELECT
      coalesce(sum(credits) FILTER (WHERE source = 'monthly_pro' AND period_month = $2), 0)::int AS monthly,
      coalesce(sum(credits) FILTER (WHERE source <> 'monthly_pro'), 0)::int AS topups
    FROM phone_credit_grants WHERE organization_id = $1`, [organizationId, month]);

  const { rows: [prior] } = await client.query<{ overflow: number }>(`
    WITH prior_months AS (
      SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS m, sum(credits_used)::int AS used
      FROM phone_usage_ledger
      WHERE organization_id = $1 AND to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM') < $2
      GROUP BY 1
    ), prior_grants AS (
      SELECT period_month AS m, sum(credits)::int AS granted
      FROM phone_credit_grants
      WHERE organization_id = $1 AND source = 'monthly_pro' AND period_month < $2
      GROUP BY 1
    )
    SELECT coalesce(sum(greatest(0, pm.used - coalesce(pg.granted, 0))), 0)::int AS overflow
    FROM prior_months pm LEFT JOIN prior_grants pg USING (m)`, [organizationId, month]);

  const { rows: [current] } = await client.query<{ used: number; sms: number; voice: number; micro_eur: number; today: number }>(`
    SELECT
      coalesce(sum(credits_used) FILTER (WHERE to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM') = $2), 0)::int AS used,
      count(*) FILTER (WHERE to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM') = $2 AND channel = 'sms')::int AS sms,
      count(*) FILTER (WHERE to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM') = $2 AND channel = 'voice')::int AS voice,
      coalesce(sum(estimated_cost_micro_eur) FILTER (WHERE to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM') = $2), 0)::int AS micro_eur,
      count(*) FILTER (WHERE created_at >= date_trunc('day', $3::timestamptz AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')::int AS today
    FROM phone_usage_ledger WHERE organization_id = $1`, [organizationId, month, now]);

  const { rows: byCountry } = await client.query<{ country_code: string; sms: number; voice: number; credits: number; micro_eur: number }>(`
    SELECT country_code,
      count(*) FILTER (WHERE channel = 'sms')::int AS sms,
      count(*) FILTER (WHERE channel = 'voice')::int AS voice,
      sum(credits_used)::int AS credits,
      sum(estimated_cost_micro_eur)::int AS micro_eur
    FROM phone_usage_ledger
    WHERE organization_id = $1 AND to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM') = $2
    GROUP BY country_code ORDER BY credits DESC, country_code`, [organizationId, month]);

  const { rows: warnings } = await client.query<{ threshold: WarningThreshold }>(
    "SELECT threshold FROM phone_warning_receipts WHERE organization_id = $1 AND period_month = $2 ORDER BY threshold",
    [organizationId, month],
  );

  const monthlyAllowance = grants?.monthly ?? 0;
  const topupRemaining = Math.max(0, (grants?.topups ?? 0) - (prior?.overflow ?? 0));
  const totalPool = monthlyAllowance + topupRemaining;
  const usedThisMonth = current?.used ?? 0;
  const remaining = Math.max(0, totalPool - usedThisMonth);

  return {
    plan,
    month,
    monthlyAllowance,
    topupRemaining,
    totalPool,
    usedThisMonth,
    remaining,
    dailyLimit,
    sentToday: current?.today ?? 0,
    warningsSent: warnings.map((row) => row.threshold),
    smsCount: current?.sms ?? 0,
    voiceCount: current?.voice ?? 0,
    estimatedCostEur: Number(((current?.micro_eur ?? 0) / 1_000_000).toFixed(4)),
    byCountry: byCountry.map((row) => ({
      countryCode: row.country_code,
      smsCount: row.sms,
      voiceCount: row.voice,
      creditsUsed: row.credits,
      estimatedCostEur: Number((row.micro_eur / 1_000_000).toFixed(4)),
    })),
  };
}

export function readPhoneCredits(pool: Pool, organizationId: string, now: Date, hosted: boolean, dailyLimit = DEFAULT_DAILY_PHONE_LIMIT) {
  return transact(pool, async (client) => {
    await lockPhoneAccount(client, organizationId);
    return computeSummary(client, organizationId, now, hosted, dailyLimit);
  });
}

async function emitWarnings(client: PoolClient, organizationId: string, month: string, used: number, poolTotal: number,
  alreadySent: readonly WarningThreshold[], now: Date): Promise<WarningThreshold[]> {
  const crossed = crossedWarningThresholds(used, poolTotal, alreadySent);
  const newlyRecorded: WarningThreshold[] = [];
  for (const threshold of crossed) {
    const { rowCount } = await client.query(`INSERT INTO phone_warning_receipts (organization_id, period_month, threshold, sent_at)
      VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, [organizationId, month, threshold, now]);
    if (rowCount) newlyRecorded.push(threshold);
  }
  return newlyRecorded;
}

export function createPhoneAuthorizer(pool: Pool, clock: Clock, hosted: boolean, hooks: CreditAlertHook = {}) {
  const dailyLimit = hooks.dailyLimit ?? DEFAULT_DAILY_PHONE_LIMIT;
  let lastGlobalAlertMonth: string | null = null;

  return async function authorize(message: DeliveryMessage, channel: PhoneChannel, _phone: string, country: CountryPricing): Promise<PhoneAuthorization> {
    const now = clock.now();
    const charge = phoneCharge(country, channel);
    const check = await transact(pool, async (client) => {
      await lockPhoneAccount(client, message.organizationId);
      const summary = await computeSummary(client, message.organizationId, now, hosted, dailyLimit);
      if (hosted && summary.plan !== "pro") return { allowed: false as const, errorCode: "pro_plan_required", warnings: [] as WarningThreshold[], summary };
      if (summary.sentToday >= dailyLimit) return { allowed: false as const, errorCode: "daily_limit_exceeded", warnings: [] as WarningThreshold[], summary };
      if (hosted && summary.remaining < charge.credits) {
        const warnings = await emitWarnings(client, message.organizationId, summary.month, summary.totalPool, summary.totalPool, summary.warningsSent, now);
        return { allowed: false as const, errorCode: "insufficient_credits", warnings, summary };
      }
      return { allowed: true as const, summary };
    });

    if (!check.allowed) {
      for (const threshold of check.warnings) {
        void hooks.onOrgWarning?.(message.organizationId, threshold, {
          used: check.summary.usedThisMonth, pool: check.summary.totalPool, remaining: check.summary.remaining, month: check.summary.month,
        }).catch(() => undefined);
      }
      return { allowed: false, errorCode: check.errorCode };
    }

    return {
      allowed: true,
      country,
      async recordSent(receiptId) {
        const sentAt = clock.now();
        const post = await transact(pool, async (client) => {
          await lockPhoneAccount(client, message.organizationId);
          await client.query(`INSERT INTO phone_usage_ledger
            (organization_id, notification_id, incident_id, user_id, channel, country_code, credits_used, estimated_cost_micro_eur, provider_sid, created_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [message.organizationId, message.notificationId, message.incidentId, message.userId,
            channel, country.code, charge.credits, charge.microEur, receiptId ?? null, sentAt]);
          const updated = await computeSummary(client, message.organizationId, sentAt, hosted, dailyLimit);
          const warnings = hosted
            ? await emitWarnings(client, message.organizationId, updated.month, updated.usedThisMonth, updated.totalPool, updated.warningsSent, sentAt)
            : [];
          return { updated, warnings };
        });

        for (const threshold of post.warnings) {
          void hooks.onOrgWarning?.(message.organizationId, threshold, {
            used: post.updated.usedThisMonth, pool: post.updated.totalPool, remaining: post.updated.remaining, month: post.updated.month,
          }).catch(() => undefined);
        }

        if (hooks.monthlySpendAlertEur && hooks.onMonthlySpendExceeded && lastGlobalAlertMonth !== post.updated.month) {
          const { rows: [total] } = await pool.query<{ micro_eur: number }>(`
            SELECT coalesce(sum(estimated_cost_micro_eur), 0)::int AS micro_eur
            FROM phone_usage_ledger WHERE to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM') = $1`, [post.updated.month]);
          const costEur = (total?.micro_eur ?? 0) / 1_000_000;
          if (costEur >= hooks.monthlySpendAlertEur) {
            lastGlobalAlertMonth = post.updated.month;
            void hooks.onMonthlySpendExceeded(post.updated.month, Number(costEur.toFixed(4)), hooks.monthlySpendAlertEur).catch(() => undefined);
          }
        }
      },
    };
  };
}

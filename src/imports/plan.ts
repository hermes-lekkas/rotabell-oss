// SPDX-License-Identifier: AGPL-3.0-only

import { Temporal } from "@js-temporal/polyfill";
import { z } from "zod";

export type Source = "grafana-oncall" | "opsgenie";
export type ImportTarget = { email: string } | { schedule: string };
interface Layer { startDate: string; handoffTime: string; shiftDays: number; users: string[] }
interface Schedule { sourceId: string; name: string; timezone: string; layers: Layer[] }
interface Step { delaySeconds: number; targets: ImportTarget[] }
interface Policy { name: string; steps: Step[]; repeat: number }
export interface ImportPlan { schedules: Schedule[]; policies: Policy[]; warnings: string[] }

const id = z.string().min(1);
const title = z.string().trim().min(1).max(200);
const reference = z.object({ id: id.optional(), username: z.string().optional(), type: id });
const timezone = z.string().min(1).max(128);
const aliases = z.array(z.object({ id, email: z.email().optional(), username: z.email().optional() })).default([]);
const cadence = z.string();
const daily = z.int().positive().max(366).default(1);
const grafana = z.object({
  users: aliases,
  schedules: z.array(z.object({ id, name: title, type: id, time_zone: timezone.nullish(), shifts: z.array(id).default([]), ical_url_overrides: z.string().nullish() })),
  shifts: z.array(z.object({ id, type: id, start: z.string(), time_zone: timezone.nullish(), frequency: cadence.optional(), interval: daily,
    duration: z.int().positive(), until: z.string().nullish(), by_day: z.array(z.string()).nullish(), by_month: z.array(z.int()).nullish(),
    by_monthday: z.array(z.int()).nullish(), rolling_users: z.array(z.array(id)).optional(), start_rotation_from_user_index: z.int().nonnegative().default(0) })),
  chains: z.array(z.object({ id, name: title })),
  steps: z.array(z.object({ escalation_chain_id: id, position: z.int().nonnegative(), type: id, important: z.boolean().optional(),
    duration: z.int().nonnegative().optional(), persons_to_notify: z.array(id).optional(), notify_on_call_from_schedule: id.optional() })),
});

const opsgenie = z.object({
  users: aliases,
  schedules: z.array(z.object({ id, name: title, timezone, enabled: z.boolean().default(true),
    rotations: z.array(z.object({ type: cadence, startDate: z.iso.datetime({ offset: true }), endDate: z.string().nullish(), length: daily,
      participants: z.array(reference).min(1), timeRestriction: z.unknown().optional() })).default([]) })),
  escalations: z.array(z.object({ name: title,
    rules: z.array(z.object({ condition: id, notifyType: id, delay: z.object({ timeAmount: z.int().nonnegative(), timeUnit: id.default("minutes") }), recipient: reference })),
    repeat: z.object({ waitInterval: z.int().nonnegative(), count: z.int().min(0).max(20).default(0),
      resetRecipientStates: z.boolean().optional(), closeAlertAfterAll: z.boolean().optional() }).nullish() })),
});

function exact<T>(value: T | null | undefined, message: string): T {
  if (value === undefined || value === null) throw new Error(message);
  return value;
}

function days(frequency: string | undefined, interval: number) {
  if (frequency === "daily") return interval;
  if (frequency === "weekly" && interval * 7 <= 366) return interval * 7;
  throw new Error("unsupported shift frequency or length");
}

function anchor(local: Temporal.PlainDateTime, shiftDays: number, users: string[]): Layer {
  if (!users.length || users.length > 100) throw new Error("unsupported number of rotation members");
  return { startDate: local.toPlainDate().toString(), handoffTime: local.toPlainTime().toString({ smallestUnit: "second" }), shiftDays, users };
}

function userResolver(users: z.infer<typeof aliases>) {
  const map = new Map(users.map((user) => [user.id, user.email ?? user.username]));
  return (value: string | undefined) => {
    const email = value ? map.get(value) ?? value : "";
    if (!z.email().safeParse(email).success) throw new Error("a source user has no email mapping");
    return email.toLowerCase();
  };
}

function collect<T extends { name: string }, U>(items: T[], output: U[], warnings: string[], convert: (item: T) => U) {
  for (const item of items) {
    try { output.push(convert(item)); }
    catch (error) { warnings.push(`Skipped ${item.name} (${(error as Error).message})`); }
  }
}

function mapGrafana(input: z.infer<typeof grafana>, result: ImportPlan) {
  const user = userResolver(input.users);
  const shifts = new Map(input.shifts.map((shift) => [shift.id, shift]));
  collect(input.schedules, result.schedules, result.warnings, (schedule) => {
    if (schedule.type !== "calendar" || schedule.shifts.length !== 1 || schedule.ical_url_overrides) throw new Error("requires one built-in calendar rotation");
    const shift = exact(shifts.get(schedule.shifts[0] ?? ""), "rotation missing from export");
    const timezone = shift.time_zone ?? schedule.time_zone ?? "UTC";
    const local = Temporal.PlainDateTime.from(shift.start);
    local.toZonedDateTime(timezone);
    const shiftDays = days(shift.frequency, shift.interval);
    if (shift.type !== "rolling_users" || shift.until || shift.by_day?.length || shift.by_month?.length || shift.by_monthday?.length
      || shift.duration !== shiftDays * 86400) throw new Error("requires a continuous, unrestricted full-day rotation");
    const groups = exact(shift.rolling_users, "rotation users are missing");
    const size = groups[0]?.length ?? 0;
    if (!size || size > 20 || groups.some((group) => group.length !== size) || shift.start_rotation_from_user_index >= groups.length) {
      throw new Error("rotation slots must contain the same number of responders");
    }
    const offset = shift.start_rotation_from_user_index;
    const rotated = [...groups.slice(offset), ...groups.slice(0, offset)];
    const layers = Array.from({ length: size }, (_, i) => anchor(local, shiftDays, rotated.map((group) => user(group[i]))));
    return { sourceId: schedule.id, name: schedule.name, timezone, layers };
  });

  collect(input.chains, result.policies, result.warnings, (chain) => {
    const steps: Step[] = [];
    const ordered = input.steps.filter((step) => step.escalation_chain_id === chain.id).sort((a, b) => a.position - b.position);
    for (const step of ordered) {
      if (step.important) throw new Error("important channel rules require manual review");
      if (step.type === "wait") {
        const previous = exact(steps.at(-1), "a leading wait requires manual review");
        previous.delaySeconds += exact(step.duration, "wait duration is missing");
      } else if (step.type === "notify_persons" && step.persons_to_notify?.length) {
        steps.push({ delaySeconds: 0, targets: step.persons_to_notify.map((id) => ({ email: user(id) })) });
      } else if (step.type === "notify_on_call_from_schedule" && step.notify_on_call_from_schedule) {
        steps.push({ delaySeconds: 0, targets: [{ schedule: step.notify_on_call_from_schedule }] });
      } else throw new Error(`unsupported step ${step.type}`);
    }
    if (!steps.length) throw new Error("no supported notification step");
    return { name: chain.name, steps, repeat: 0 };
  });
}

function mapOpsgenie(input: z.infer<typeof opsgenie>, result: ImportPlan) {
  const user = userResolver(input.users);
  collect(input.schedules, result.schedules, result.warnings, (schedule) => {
    if (!schedule.enabled || !schedule.rotations.length) throw new Error("the schedule has no enabled rotations");
    const layers = schedule.rotations.map((rotation) => {
      if (rotation.endDate || rotation.timeRestriction || rotation.participants.some(({ type }) => type !== "user")) {
        throw new Error("end dates, restricted rotations, and non-user participants require manual review");
      }
      const local = Temporal.Instant.from(rotation.startDate).toZonedDateTimeISO(schedule.timezone).toPlainDateTime();
      return anchor(local, days(rotation.type, rotation.length), rotation.participants.map((member) => user(member.username ?? member.id)));
    });
    return { sourceId: schedule.id, name: schedule.name, timezone: schedule.timezone, layers };
  });

  collect(input.escalations, result.policies, result.warnings, (escalation) => {
    if (escalation.repeat?.resetRecipientStates || escalation.repeat?.closeAlertAfterAll) throw new Error("repeat state changes require manual review");
    const groups = new Map<number, ImportTarget[]>();
    for (const rule of escalation.rules) {
      if (rule.condition !== "if-not-acked" || rule.notifyType !== "default" || rule.delay.timeUnit !== "minutes") {
        throw new Error("requires default notifications for unacknowledged alerts, with delays in minutes");
      }
      const target = rule.recipient.type === "schedule" ? { schedule: exact(rule.recipient.id, "schedule ID is missing") }
        : rule.recipient.type === "user" ? { email: user(rule.recipient.username ?? rule.recipient.id) } : null;
      const minutes = rule.delay.timeAmount;
      groups.set(minutes, [...(groups.get(minutes) ?? []), exact(target, "unsupported escalation recipient")]);
    }
    const ordered = [...groups].sort(([a], [b]) => a - b);
    if (ordered[0]?.[0] !== 0) throw new Error("the first notification must be immediate");
    const repeat = escalation.repeat?.count ?? 0;
    const steps = ordered.map(([minutes, targets], i) => ({ targets,
      delaySeconds: 60 * (ordered[i + 1] ? ordered[i + 1]![0] - minutes : repeat ? escalation.repeat!.waitInterval : 0) }));
    return { name: escalation.name, repeat, steps };
  });
}

export function planImport(source: Source, payload: unknown): ImportPlan {
  const result: ImportPlan = { schedules: [], policies: [], warnings: [] };
  if (source === "grafana-oncall") mapGrafana(grafana.parse(payload), result);
  else mapOpsgenie(opsgenie.parse(payload), result);
  const known = new Set(result.schedules.map(({ sourceId }) => sourceId));
  result.policies = result.policies.filter(({ name, steps }) => {
    const fits = steps.length <= 25 && steps.every(({ delaySeconds, targets }) => delaySeconds <= 2_592_000
      && targets.length <= 100 && targets.every((target) => "email" in target || known.has(target.schedule)));
    if (!fits) result.warnings.push(`Skipped ${name} (requires an imported schedule or exceeds Rotabell policy limits)`);
    return fits;
  });
  return result;
}

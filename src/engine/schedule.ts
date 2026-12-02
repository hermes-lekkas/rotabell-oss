// SPDX-License-Identifier: AGPL-3.0-only

import { Temporal } from "@js-temporal/polyfill";

export interface RotationLayer {
  startDate: string;
  handoffTime: string;
  shiftDays: number;
  users: string[];
}

export interface ScheduleOverride {
  start: Date;
  end: Date;
  userId: string;
}

export interface Schedule {
  timezone: string;
  layers: RotationLayer[];
  /** Oldest to newest in precedence order. */
  overrides: ScheduleOverride[];
}

export function onCallUsers(schedule: Schedule, at: Date): string[] {
  const override = schedule.overrides.findLast(({ start, end }) => start <= at && at < end);
  if (override) return [override.userId];

  const instant = Temporal.Instant.fromEpochMilliseconds(at.getTime());
  const localDate = instant.toZonedDateTimeISO(schedule.timezone).toPlainDate();
  const users = new Set<string>();
  for (const layer of schedule.layers) {
    // PostgreSQL may have rounded a legacy handoff up to the following midnight.
    const endOfDay = layer.handoffTime === "24:00:00";
    const startDate = Temporal.PlainDate.from(layer.startDate).add({ days: endOfDay ? 1 : 0 });
    const elapsedDays = startDate.until(localDate).days;
    let shift = Math.floor(elapsedDays / layer.shiftDays);
    if (shift < 0 || !layer.users.length) continue;

    const handoff = startDate.add({ days: shift * layer.shiftDays })
      .toPlainDateTime(endOfDay ? "00:00:00" : layer.handoffTime)
      .toZonedDateTime(schedule.timezone);
    if (Temporal.Instant.compare(instant, handoff.toInstant()) < 0) shift--;

    const user = layer.users[shift % layer.users.length];
    if (shift >= 0 && user !== undefined) users.add(user);
  }
  return [...users];
}

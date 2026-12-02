// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MONTHLY_PRO_CREDITS,
  TOPUP_PACKS,
  crossedWarningThresholds,
  parseSupportedPhone,
  phoneCharge,
  supportedCountries,
} from "../../src/channels/phone-pricing.js";

test("supported phone numbers resolve to country credit weights and reject unsupported prefixes", () => {
  const us = parseSupportedPhone("+14155550199");
  assert.equal(us.country.code, "US");
  assert.equal(phoneCharge(us.country, "sms").credits, 1);
  assert.equal(phoneCharge(us.country, "voice").credits, 1);

  const ca = parseSupportedPhone("+14165550199", "CA");
  assert.equal(ca.country.code, "CA");

  const gr = parseSupportedPhone("+306912345678");
  assert.equal(gr.country.code, "GR");
  assert.equal(phoneCharge(gr.country, "sms").credits, 4);
  assert.equal(phoneCharge(gr.country, "voice").credits, 3);

  const gb = parseSupportedPhone("+447700900123");
  assert.equal(gb.country.code, "GB");
  assert.ok(gb.country.smsRegistrationNote.length > 0);

  assert.throws(() => parseSupportedPhone("6912345678"), /E\.164/);
  assert.throws(() => parseSupportedPhone("+8613800138000"), /not currently supported/);
  assert.ok(supportedCountries.length >= 10);
  assert.equal(MONTHLY_PRO_CREDITS, 500);
  assert.equal(TOPUP_PACKS.topup500.credits, 500);
  assert.equal(TOPUP_PACKS.topup500.amountCents, 2000);
  assert.equal(TOPUP_PACKS.topup2000.credits, 2000);
  assert.equal(TOPUP_PACKS.topup2000.amountCents, 7000);
});

test("credit warning thresholds trigger at 50%, 80%, and 100% without repeating", () => {
  assert.deepEqual(crossedWarningThresholds(249, 500, []), []);
  assert.deepEqual(crossedWarningThresholds(250, 500, []), [50]);
  assert.deepEqual(crossedWarningThresholds(400, 500, [50]), [80]);
  assert.deepEqual(crossedWarningThresholds(500, 500, [50, 80]), [100]);
  assert.deepEqual(crossedWarningThresholds(500, 500, []), [50, 80, 100]);
  assert.deepEqual(crossedWarningThresholds(10, 0, []), [50, 80, 100]);
});

// SPDX-License-Identifier: AGPL-3.0-only

export type PhoneChannel = "sms" | "voice";
export type WarningThreshold = 50 | 80 | 100;

export interface CountryPricing {
  code: string;
  name: string;
  dialCode: string;
  smsCredits: number;
  voiceCredits: number;
  smsMicroEur: number;
  voiceMicroEur: number;
  smsRegistrationNote: string;
}

export const MONTHLY_PRO_CREDITS = 500;
export const DEFAULT_DAILY_PHONE_LIMIT = 50;
export const WARNING_THRESHOLDS: readonly WarningThreshold[] = [50, 80, 100];

export const TOPUP_PACKS = {
  topup500: { credits: 500, amountCents: 2000, label: "500 phone credits" },
  topup2000: { credits: 2000, amountCents: 7000, label: "2,000 phone credits" },
} as const;
export type TopupPack = keyof typeof TOPUP_PACKS;

/**
 * Supported countries chosen for EU/UK/North America/ANZ developer teams with
 * predictable Twilio delivery. One credit represents ~€0.02 of Twilio cost.
 */
export const supportedCountries: readonly CountryPricing[] = [
  { code: "US", name: "United States", dialCode: "+1", smsCredits: 1, voiceCredits: 1, smsMicroEur: 15_000, voiceMicroEur: 14_000,
    smsRegistrationNote: "Long-code SMS requires A2P 10DLC or verified toll-free sender registration in Twilio." },
  { code: "CA", name: "Canada", dialCode: "+1", smsCredits: 1, voiceCredits: 1, smsMicroEur: 15_000, voiceMicroEur: 14_000,
    smsRegistrationNote: "Long-code or verified toll-free Twilio number supports two-way SMS acknowledgement." },
  { code: "GB", name: "United Kingdom", dialCode: "+44", smsCredits: 3, voiceCredits: 2, smsMicroEur: 48_000, voiceMicroEur: 32_000,
    smsRegistrationNote: "UK long-code supports two-way SMS; alphanumeric sender IDs require registration." },
  { code: "IE", name: "Ireland", dialCode: "+353", smsCredits: 4, voiceCredits: 2, smsMicroEur: 72_000, voiceMicroEur: 36_000,
    smsRegistrationNote: "Use a Twilio long-code for two-way SMS; ComReg requires pre-registration for alphanumeric IDs." },
  { code: "DE", name: "Germany", dialCode: "+49", smsCredits: 5, voiceCredits: 3, smsMicroEur: 88_000, voiceMicroEur: 45_000,
    smsRegistrationNote: "Long-code supports two-way SMS; check regulatory bundle requirements for local German numbers." },
  { code: "NL", name: "Netherlands", dialCode: "+31", smsCredits: 5, voiceCredits: 3, smsMicroEur: 88_000, voiceMicroEur: 48_000,
    smsRegistrationNote: "Long-code supports two-way SMS acknowledgement." },
  { code: "SE", name: "Sweden", dialCode: "+46", smsCredits: 3, voiceCredits: 2, smsMicroEur: 56_000, voiceMicroEur: 35_000,
    smsRegistrationNote: "Long-code supports two-way SMS acknowledgement." },
  { code: "PL", name: "Poland", dialCode: "+48", smsCredits: 2, voiceCredits: 2, smsMicroEur: 38_000, voiceMicroEur: 34_000,
    smsRegistrationNote: "Long-code supports two-way SMS acknowledgement." },
  { code: "ES", name: "Spain", dialCode: "+34", smsCredits: 4, voiceCredits: 3, smsMicroEur: 78_000, voiceMicroEur: 48_000,
    smsRegistrationNote: "Long-code supports two-way SMS acknowledgement." },
  { code: "GR", name: "Greece", dialCode: "+30", smsCredits: 4, voiceCredits: 3, smsMicroEur: 72_000, voiceMicroEur: 48_000,
    smsRegistrationNote: "Long-code supports two-way SMS; alphanumeric sender IDs require Greek carrier compliance." },
  { code: "AU", name: "Australia", dialCode: "+61", smsCredits: 3, voiceCredits: 2, smsMicroEur: 52_000, voiceMicroEur: 36_000,
    smsRegistrationNote: "Long-code supports two-way SMS; alphanumeric IDs require ACMA sender registration." },
];

const byCode = new Map(supportedCountries.map((country) => [country.code, country]));
const orderedByDial = [...supportedCountries].sort((left, right) => right.dialCode.length - left.dialCode.length);
const e164 = /^\+[1-9]\d{7,14}$/;

export function parseSupportedPhone(raw: string, countryCode?: string): { phone: string; country: CountryPricing } {
  const phone = raw.trim().replace(/[\s().-]+/g, "");
  if (!e164.test(phone)) throw new Error("Phone number must be in E.164 format (for example +306912345678)");
  if (countryCode) {
    const requested = byCode.get(countryCode.toUpperCase());
    if (!requested) throw new Error(`Country ${countryCode} is not currently supported for phone and SMS`);
    if (!phone.startsWith(requested.dialCode)) {
      throw new Error(`Phone number must start with ${requested.dialCode} for ${requested.name}`);
    }
    return { phone, country: requested };
  }
  const matched = orderedByDial.find((country) => phone.startsWith(country.dialCode));
  if (!matched) throw new Error("This country prefix is not currently supported for phone and SMS");
  return { phone, country: matched };
}

export function phoneCharge(country: CountryPricing, channel: PhoneChannel): { credits: number; microEur: number } {
  return channel === "sms"
    ? { credits: country.smsCredits, microEur: country.smsMicroEur }
    : { credits: country.voiceCredits, microEur: country.voiceMicroEur };
}

export function crossedWarningThresholds(usedCredits: number, totalGranted: number, alreadySent: readonly number[]): WarningThreshold[] {
  const ratio = totalGranted <= 0 ? 100 : (usedCredits * 100) / totalGranted;
  return WARNING_THRESHOLDS.filter((threshold) => ratio >= threshold && !alreadySent.includes(threshold));
}

export function periodMonth(at: Date): string {
  return `${at.getUTCFullYear()}-${String(at.getUTCMonth() + 1).padStart(2, "0")}`;
}

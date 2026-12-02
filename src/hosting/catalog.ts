// SPDX-License-Identifier: AGPL-3.0-only

export const prices = { team: { month: 2900, year: 29000 }, pro: { month: 7900, year: 79000 } } as const;
export const checkoutCurrencies = ["usd", "eur"] as const;
export type CheckoutCurrency = typeof checkoutCurrencies[number];

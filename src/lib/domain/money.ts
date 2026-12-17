import type { Cents } from "./types";

/** Dollars (as a model or a human writes them) to integer cents. */
export function dollarsToCents(dollars: number): Cents {
  return Math.round(dollars * 100);
}

export function centsToDollars(cents: Cents): number {
  return cents / 100;
}

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const usdWhole = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

/** '$8,412.00' */
export function formatCents(cents: Cents): string {
  return usd.format(cents / 100);
}

/** '$8,412' (for headline counters) */
export function formatCentsWhole(cents: Cents): string {
  return usdWhole.format(Math.round(cents / 100));
}

/** Parse a human-typed amount like '$8,412.00' or '8412' into cents. Returns null if unparseable. */
export function parseAmountToCents(input: string): Cents | null {
  const cleaned = input.replace(/[$,\s]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  return dollarsToCents(Number(cleaned));
}

/** Money for model costs: '$0.0042' */
export function formatUsdPrecise(usdAmount: number): string {
  if (usdAmount === 0) return "$0";
  if (usdAmount < 0.01) return `$${usdAmount.toFixed(4)}`;
  return `$${usdAmount.toFixed(2)}`;
}

/**
 * Finds money amounts written on a bill, in integer cents. Used to cross-check the extraction
 * ("is the total we read actually printed on the bill?") and as a fallback amount.
 */
import type { Cents } from "@/lib/domain/types";

const MAX_AMOUNTS = 100;
/** Bills are short; text past this point is not scanned (keeps the cost bounded). */
const MAX_SCANNED_CHARS = 50_000;

/** "$8,412.00", "$ 386.40", "$689", "USD 1,224.00". */
const DOLLAR_AMOUNT = /(?:\$|\bUSD)\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?(?![\d,])/gi;

/** Amounts printed without a currency sign but with cents: "8,412.00", "386.40". */
const AMOUNT_WITH_CENTS = /(?<![\d$.,])(\d{1,3}(?:,\d{3})+|\d+)\.(\d{2})(?![\d.,])/g;

function amountPartsToCents(wholeDollars: string, fraction: string | undefined): Cents | null {
  const dollars = Number(wholeDollars.replace(/,/g, ""));
  const cents = fraction ? Number(fraction.padEnd(2, "0")) : 0;
  const total = dollars * 100 + cents;
  return Number.isSafeInteger(total) ? total : null;
}

/** Every distinct money amount in the text, in cents, in order of first appearance. */
export function findMoneyAmountsCents(fullText: string): Cents[] {
  const text = fullText.slice(0, MAX_SCANNED_CHARS);
  const found: { index: number; cents: Cents }[] = [];
  for (const pattern of [DOLLAR_AMOUNT, AMOUNT_WITH_CENTS]) {
    for (const match of text.matchAll(pattern)) {
      const cents = amountPartsToCents(match[1], match[2]);
      if (cents !== null) found.push({ index: match.index ?? 0, cents });
    }
  }
  found.sort((a, b) => a.index - b.index);

  const amounts: Cents[] = [];
  for (const { cents } of found) {
    if (!amounts.includes(cents)) amounts.push(cents);
    if (amounts.length >= MAX_AMOUNTS) break;
  }
  return amounts;
}

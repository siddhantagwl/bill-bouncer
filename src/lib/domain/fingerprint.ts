import { createHash } from "node:crypto";

/**
 * Fingerprint of a bank account: the first 16 hex chars of sha256('routing:account'),
 * with all non-digits removed from both parts. Vendor records and payment drafts store
 * only this fingerprint plus the last 4 digits, never the full account number.
 *
 * Server-only (node:crypto).
 */
export function fingerprintAccount(routingNumber: string, accountNumber: string): string {
  const routing = routingNumber.replace(/\D/g, "");
  const account = accountNumber.replace(/\D/g, "");
  return createHash("sha256").update(`${routing}:${account}`).digest("hex").slice(0, 16);
}

/** Last 4 digits of an account number. */
export function last4(accountNumber: string): string {
  const digits = accountNumber.replace(/\D/g, "");
  return digits.slice(-4);
}

/**
 * ABA routing number checksum (US): 3*(d1+d4+d7) + 7*(d2+d5+d8) + (d3+d6+d9) ≡ 0 mod 10.
 */
export function isValidAbaRouting(routingNumber: string): boolean {
  const d = routingNumber.replace(/\D/g, "");
  if (d.length !== 9) return false;
  const n = d.split("").map(Number);
  const sum = 3 * (n[0] + n[3] + n[6]) + 7 * (n[1] + n[4] + n[7]) + (n[2] + n[5] + n[8]);
  return sum % 10 === 0;
}

/**
 * HMAC helpers. OWNER: platform module.
 *
 * A payment card's token binds the owner's tap to exactly what the card showed:
 * (sessionId, draft id, bill id, vendor id, amount in cents, account fingerprint).
 */
import type { PaymentDraft } from "@/lib/domain/types";

export type DraftBinding = Pick<PaymentDraft, "id" | "billId" | "vendorId" | "amountCents" | "accountFingerprint">;

export function signDraft(_sessionId: string, _d: DraftBinding): string {
  throw new Error("not implemented: platform.signDraft");
}

/** Timing-safe comparison. */
export function verifyDraft(_sessionId: string, _d: DraftBinding, _token: string): boolean {
  throw new Error("not implemented: platform.verifyDraft");
}

/** 'id.signature' for the session cookie. */
export function signSessionCookie(_id: string): string {
  throw new Error("not implemented: platform.signSessionCookie");
}

/** Returns the session id if the cookie value is authentic, else null. */
export function verifySessionCookie(_value: string): string | null {
  throw new Error("not implemented: platform.verifySessionCookie");
}

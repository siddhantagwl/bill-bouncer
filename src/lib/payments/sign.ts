/**
 * The owner's signature path. Deterministic code only; the model never reaches it.
 * OWNER: agent module.
 */
import type { SessionState } from "@/lib/domain/types";

export interface SignRequestItem {
  draftId: string;
  token: string;
}
export interface SignResultItem {
  draftId: string;
  ok: boolean;
  reason?: string;
}

/**
 * For each item: verify the HMAC token against the stored draft (exactly what the card showed),
 * re-check the vendor record (the draft's account must still be the account on file) and the
 * bill's run (lane must be 'ready'), refuse 'individual'-tier drafts in multi-item requests, and
 * be idempotent (already scheduled -> ok, no change). Pure: returns the new state + audit events.
 */
export function signDrafts(
  _state: SessionState,
  _items: SignRequestItem[],
  _now: string,
): { state: SessionState; results: SignResultItem[] } {
  throw new Error("not implemented: payments.signDrafts");
}

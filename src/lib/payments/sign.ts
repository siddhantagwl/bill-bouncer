/**
 * The owner's signature path. Deterministic code only; the model never reaches it.
 * "Scheduled" means a record in the sandbox bank: no code path moves real money.
 * OWNER: agent module.
 */
import { formatCents } from "@/lib/domain/money";
import type { AuditEvent, PaymentDraft, SessionState } from "@/lib/domain/types";
import { verifyDraft } from "@/lib/platform/signing";
import { getVendor } from "@/lib/seed";

export interface SignRequestItem {
  draftId: string;
  token: string;
}
export interface SignResultItem {
  draftId: string;
  ok: boolean;
  reason?: string;
}

type DraftCheck = { kind: "sign" } | { kind: "already-scheduled" } | { kind: "refuse"; reason: string; rejectDraft: boolean };

/** Every reason a tap can't schedule a payment, in the order they're checked. */
function checkDraftForSignature(state: SessionState, draft: PaymentDraft, token: string, multiItem: boolean): DraftCheck {
  // The tap must be bound to exactly what the card showed (session, draft, bill, vendor, amount, account).
  if (!verifyDraft(state.id, draft, token)) {
    return { kind: "refuse", reason: "This payment card doesn't match the payment on file. Reload the page and try again.", rejectDraft: false };
  }
  if (draft.status === "scheduled") return { kind: "already-scheduled" };
  if (draft.status === "rejected") return { kind: "refuse", reason: "This payment was cancelled, so it can't be signed.", rejectDraft: false };
  if (multiItem && draft.signTier === "individual") {
    return { kind: "refuse", reason: `${formatCents(draft.amountCents)} to ${draft.vendorName} needs its own signature. Sign it on its own.`, rejectDraft: false };
  }

  const vendor = getVendor(draft.vendorId);
  if (!vendor || vendor.bankOnFile.fingerprint !== draft.accountFingerprint) {
    return { kind: "refuse", reason: `The account on this payment is no longer ${draft.vendorName}'s account on file, so it was cancelled.`, rejectDraft: true };
  }
  const run = state.runs[draft.billId];
  if (!run || run.report.decision.lane !== "ready") {
    return { kind: "refuse", reason: "This bill is no longer ready to sign, so the payment was cancelled.", rejectDraft: true };
  }
  if (run.report.amountCents !== draft.amountCents || run.report.vendorId !== draft.vendorId) {
    return { kind: "refuse", reason: "This payment no longer matches the checked bill, so it was cancelled.", rejectDraft: true };
  }
  const otherScheduled = state.drafts.some((other) => other.id !== draft.id && other.billId === draft.billId && other.status === "scheduled");
  if (otherScheduled) {
    return { kind: "refuse", reason: "This bill already has a scheduled payment, so this one was cancelled.", rejectDraft: true };
  }
  return { kind: "sign" };
}

/**
 * For each item: verify the HMAC token against the stored draft (exactly what the card showed),
 * re-check the vendor record (the draft's account must still be the account on file) and the
 * bill's run (lane must be 'ready'), refuse 'individual'-tier drafts in multi-item requests, and
 * be idempotent (already scheduled -> ok, no change). Pure: returns the new state + audit events.
 */
export function signDrafts(
  state: SessionState,
  items: SignRequestItem[],
  now: string,
): { state: SessionState; results: SignResultItem[] } {
  const drafts = state.drafts.map((draft) => ({ ...draft }));
  const audit: AuditEvent[] = [];
  const results: SignResultItem[] = [];
  const multiItem = new Set(items.map((item) => item.draftId)).size > 1;

  for (const item of items) {
    const draft = drafts.find((candidate) => candidate.id === item.draftId);
    if (!draft) {
      results.push({ draftId: item.draftId, ok: false, reason: "We couldn't find that payment." });
      continue;
    }
    const check = checkDraftForSignature({ ...state, drafts }, draft, item.token, multiItem);
    if (check.kind === "already-scheduled") {
      results.push({ draftId: draft.id, ok: true });
      continue;
    }
    if (check.kind === "refuse") {
      if (check.rejectDraft) draft.status = "rejected";
      results.push({ draftId: draft.id, ok: false, reason: check.reason });
      audit.push({ at: now, billId: draft.billId, actor: "system", action: "signature-refused", detail: `A signature for ${formatCents(draft.amountCents)} to ${draft.vendorName} was refused: ${check.reason}` });
      continue;
    }
    draft.status = "scheduled";
    draft.signedAt = now;
    results.push({ draftId: draft.id, ok: true });
    audit.push({
      at: now,
      billId: draft.billId,
      actor: "owner",
      action: "payment-scheduled",
      detail: `Signed by the owner. ${formatCents(draft.amountCents)} to ${draft.vendorName} (account on file ending ${draft.accountLast4}) is scheduled in the sandbox bank. No real money moves.`,
    });
  }

  return { state: { ...state, updatedAt: now, drafts, audit: [...state.audit, ...audit] }, results };
}

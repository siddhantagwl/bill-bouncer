/**
 * Pure session changes made by the route handlers (run inside store.updateSession()). OWNER: UI module.
 */
import type { AuditEvent, CustomBillRef, RunBillResult, SessionState } from "@/lib/domain/types";

/** Thrown inside updateSession() when the bill was paid (scheduled) while it was being checked. */
export class BillAlreadyScheduledError extends Error {
  constructor() {
    super("This bill already has a payment scheduled, so it can't be checked again.");
    this.name = "BillAlreadyScheduledError";
  }
}

export function billHasScheduledPayment(state: SessionState, billId: string): boolean {
  return state.drafts.some((draft) => draft.billId === billId && draft.status === "scheduled");
}

/**
 * Stores a fresh check of a bill: replaces the bill's previous run and its unsigned drafts, adds
 * the new draft (if any) and appends the audit events. Refuses a bill with a scheduled payment.
 */
export function applyBillRunToSession(state: SessionState, result: RunBillResult): SessionState {
  const billId = result.run.billId;
  if (billHasScheduledPayment(state, billId)) throw new BillAlreadyScheduledError();
  const otherDrafts = state.drafts.filter((draft) => draft.billId !== billId || draft.status === "scheduled");
  return {
    ...state,
    runs: { ...state.runs, [billId]: result.run },
    drafts: result.draft ? [...otherDrafts, result.draft] : otherDrafts,
    audit: [...state.audit, ...result.audit],
  };
}

export function addVisitorBillToSession(state: SessionState, ref: CustomBillRef): SessionState {
  const event: AuditEvent = {
    at: ref.createdAt,
    billId: ref.id,
    actor: "owner",
    action: "bill-added",
    detail:
      ref.source === "custom-pdf"
        ? `You dropped in a PDF bill (${ref.subject}). It will be removed in an hour.`
        : `You made a test bill from "${ref.fromName}". It will be removed in an hour.`,
  };
  return { ...state, customBills: [...state.customBills, ref], audit: [...state.audit, event] };
}

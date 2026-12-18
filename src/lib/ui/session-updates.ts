/**
 * Pure session changes made by the route handlers (run inside store.updateSession()). OWNER: UI module.
 */
import type { AuditEvent, BillRun, CustomBillRef, PaymentDraft, RunBillResult, SessionState } from "@/lib/domain/types";
import { blockRunAfterConfirmedFraudCall, findConfirmedFraudCall } from "@/lib/payments/call";
import { recheckRunAgainstSessionDrafts } from "@/lib/payments/verified-run-draft";
import { MAX_ACTIVE_VISITOR_BILLS } from "@/lib/platform/limits";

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
 * The bill's draft from an earlier check, kept when a re-check refused a second one ("a payment for
 * this bill is already lined up") and the bill is still ready for exactly that payment.
 */
function findDraftStillMatchingRun(drafts: PaymentDraft[], run: BillRun): PaymentDraft | null {
  const { report } = run;
  if (report.decision.lane !== "ready") return null;
  return (
    drafts.find(
      (draft) =>
        draft.billId === run.billId &&
        draft.status === "awaiting-signature" &&
        draft.vendorId === report.vendorId &&
        draft.amountCents === report.amountCents,
    ) ?? null
  );
}

/** The draft still fits the run: the run is ready for exactly this supplier and amount. */
function draftFitsRun(draft: PaymentDraft, run: BillRun): boolean {
  return run.report.decision.lane === "ready" && draft.vendorId === run.report.vendorId && draft.amountCents === run.report.amountCents;
}

/**
 * Stores a fresh check of a bill: replaces the bill's previous run, adds the new draft (if any)
 * and appends the audit events. Refuses a bill with a scheduled payment.
 *
 * - The bill's earlier unsigned draft is dropped, unless the new check is still ready for exactly
 *   that payment and made no draft of its own (the gate allows only one per bill).
 * - Bills are checked in parallel, so another bill's payment may have been saved while this one
 *   was being checked. Under the session lock, the run is checked again against the session's
 *   other payments (the same invoice blocks it; about the same amount, an order already used up,
 *   or one regular bill too many holds it), and a draft the bill no longer supports is withdrawn.
 * - A bill the supplier already disowned on the phone stays blocked (R-CALL-FRAUD), with no draft:
 *   a re-check never lowers a call-confirmed fraud.
 */
export function applyBillRunToSession(state: SessionState, result: RunBillResult): SessionState {
  const billId = result.run.billId;
  if (billHasScheduledPayment(state, billId)) throw new BillAlreadyScheduledError();
  const otherBillsDrafts = state.drafts.filter((draft) => draft.billId !== billId);

  let run = recheckRunAgainstSessionDrafts(result.run, otherBillsDrafts);
  const fraudCall = findConfirmedFraudCall(state.calls, billId);
  if (fraudCall) run = blockRunAfterConfirmedFraudCall(run, fraudCall);

  let draft = result.draft;
  const audit: AuditEvent[] = [...result.audit];
  if (draft && !draftFitsRun(draft, run)) {
    const why = run.report.decision.reasons.at(fraudCall ? 0 : -1)?.text ?? "The bill no longer passes every check.";
    audit.push({
      at: draft.createdAt,
      billId,
      actor: "system",
      action: "payment-withdrawn",
      detail: `The payment lined up for this bill was withdrawn. ${why}`,
    });
    draft = null;
  }
  const keptDraft = draft === null ? findDraftStillMatchingRun(state.drafts, run) : null;
  const billDraft = draft ?? keptDraft;

  return {
    ...state,
    runs: { ...state.runs, [billId]: run },
    drafts: billDraft ? [...otherBillsDrafts, billDraft] : otherBillsDrafts,
    audit: [...state.audit, ...audit],
  };
}

/** Thrown inside updateSession() when the session already has the most visitor bills it may hold. */
export class TooManyVisitorBillsError extends Error {
  constructor() {
    super(
      `You can have up to ${MAX_ACTIVE_VISITOR_BILLS} of your own bills at a time. Each one is removed an hour after you add it, or choose "Start over" to clear them now.`,
    );
    this.name = "TooManyVisitorBillsError";
  }
}

export function sessionHasRoomForVisitorBill(state: SessionState): boolean {
  return state.customBills.length < MAX_ACTIVE_VISITOR_BILLS;
}

/**
 * Adds a visitor bill's pointer and an audit event. The limit is checked here, inside the session
 * lock, so parallel uploads can't go past it: throws TooManyVisitorBillsError when the session is full.
 */
export function addVisitorBillToSession(state: SessionState, ref: CustomBillRef): SessionState {
  if (!sessionHasRoomForVisitorBill(state)) throw new TooManyVisitorBillsError();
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

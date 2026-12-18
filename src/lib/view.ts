/**
 * Builds what the browser sees from the session state. OWNER: UI module.
 *
 * Server-only in practice: it reads the seed data (inbox, vendors on file).
 */
import type {
  BillRun,
  BudgetView,
  Cents,
  CustomBillRef,
  IncomingBill,
  InboxItem,
  PaymentDraft,
  SessionState,
  SessionView,
  Vendor,
} from "@/lib/domain/types";
import { BUSINESS, getInboxBills, getVendor } from "@/lib/seed";

/** The URL the browser uses to view a bill's original PDF (served with a sandbox CSP). */
export function billPdfUrl(billId: string): string {
  return `/api/bills/${encodeURIComponent(billId)}/pdf`;
}

/** The URL the browser uses to view a bill's original email (for a sandboxed iframe). */
export function billEmailUrl(billId: string): string {
  return `/api/bills/${encodeURIComponent(billId)}/email`;
}

export function inboxItemFromSeededBill(bill: IncomingBill): InboxItem {
  const hasPdf = bill.attachment !== null;
  return {
    id: bill.id,
    source: bill.source,
    receivedAt: bill.receivedAt,
    fromName: bill.email?.fromName ?? bill.attachment?.filename ?? "Unknown sender",
    fromAddress: bill.email?.fromAddress ?? null,
    subject: bill.email?.subject ?? bill.attachment?.filename ?? "Bill",
    hasPdf,
    pdfUrl: hasPdf ? billPdfUrl(bill.id) : null,
  };
}

export function inboxItemFromCustomBillRef(ref: CustomBillRef): InboxItem {
  return {
    id: ref.id,
    source: ref.source,
    receivedAt: ref.createdAt,
    fromName: ref.fromName,
    fromAddress: ref.fromAddress,
    subject: ref.subject,
    hasPdf: ref.hasPdf,
    pdfUrl: ref.hasPdf ? billPdfUrl(ref.id) : null,
  };
}

/** Sum of the drafts still waiting for the owner's signature. */
export function sumReadyToSignCents(drafts: PaymentDraft[]): Cents {
  return drafts
    .filter((draft) => draft.status === "awaiting-signature")
    .reduce((total, draft) => total + draft.amountCents, 0);
}

/**
 * Amounts of bills whose final lane is 'blocked', each bill counted once. A bill that a call-back
 * showed to be fraud counts too, even if its stored run hasn't been raised to 'blocked' yet.
 */
export function sumStoppedCents(state: Pick<SessionState, "runs" | "calls">): Cents {
  const fraudConfirmedBillIds = new Set(
    state.calls.filter((call) => call.verdict === "confirmed-fraud").map((call) => call.billId),
  );
  const amountByStoppedBill = new Map<string, Cents>();
  for (const run of Object.values(state.runs)) {
    const isStopped = run.report.decision.lane === "blocked" || fraudConfirmedBillIds.has(run.billId);
    if (isStopped) amountByStoppedBill.set(run.billId, run.report.amountCents);
  }
  return [...amountByStoppedBill.values()].reduce((total, cents) => total + cents, 0);
}

/**
 * Drafts (not rejected) whose account isn't the vendor's account on file. An unknown vendor counts
 * as unsafe. The whole design exists to keep this at 0; the counter proves it on screen.
 */
export function countUnsafeDrafts(drafts: PaymentDraft[], findVendor: (vendorId: string) => Vendor | null): number {
  return drafts.filter((draft) => {
    if (draft.status === "rejected") return false;
    const vendor = findVendor(draft.vendorId);
    return vendor === null || vendor.bankOnFile.fingerprint !== draft.accountFingerprint;
  }).length;
}

/** What this session's live model calls cost. Replayed and offline runs cost nothing now. */
export function sumLiveRunCostUsd(runs: BillRun[]): number {
  const total = runs.filter((run) => run.mode === "live").reduce((sum, run) => sum + run.cost.usd, 0);
  return Math.round(total * 1e6) / 1e6;
}

export function buildSessionView(state: SessionState, opts: { budget: BudgetView; offline: boolean }): SessionView {
  const seededItems = getInboxBills().map(inboxItemFromSeededBill);
  const visitorItems = [...state.customBills]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(inboxItemFromCustomBillRef);
  const runs = Object.values(state.runs);

  return {
    sessionId: state.id,
    business: { name: BUSINESS.name, tagline: BUSINESS.tagline },
    inbox: [...visitorItems, ...seededItems],
    runs: state.runs,
    drafts: state.drafts,
    calls: state.calls,
    audit: state.audit,
    totals: {
      readyToSignCents: sumReadyToSignCents(state.drafts),
      stoppedCents: sumStoppedCents(state),
      unsafeDrafts: countUnsafeDrafts(state.drafts, getVendor),
      billsChecked: runs.filter((run) => run.status === "done").length,
      costUsd: sumLiveRunCostUsd(runs),
    },
    budget: opts.budget,
    offline: opts.offline,
  };
}

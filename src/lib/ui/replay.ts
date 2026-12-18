/**
 * Replaying a seeded bill's latest live run (budget-aware replay, design section 3). OWNER: UI module.
 *
 * A replayed run was recorded in someone else's session, so its payment draft (if any) can't be
 * reused: drafts are HMAC-bound to the session. The route asks the payments module for a fresh
 * draft (`buildDraftForVerifiedRun`, the same gate as the agent's payment tool); this file only
 * relabels the run and writes the audit events.
 */
import type { AuditEvent, BillRun, PaymentDraft } from "@/lib/domain/types";

/**
 * A live run may be stored for other sessions to replay only when nothing in THIS session could
 * have shaped it: no payment (waiting or scheduled, for any bill) to the same supplier. Those
 * payments make the checks hold or block the bill (the same invoice, about the same amount, an
 * order already used up, one regular bill too many) and make the payment gate refuse a draft, so
 * a run made beside them would replay a false hold, with a false reason, everywhere else.
 * Replays are re-checked against each session's own payments instead.
 */
export function canStoreRunForReplay(run: BillRun, sessionDrafts: readonly PaymentDraft[]): boolean {
  if (run.status !== "done") return false;
  const vendorId = run.report.vendorId;
  if (vendorId === null) return true;
  return !sessionDrafts.some((draft) => draft.status !== "rejected" && draft.vendorId === vendorId);
}

/** The stored live run, relabelled as a replay for this session. */
export function relabelRunAsReplay(storedRun: BillRun, nowIso: string): BillRun {
  return { ...storedRun, mode: "replay", startedAt: nowIso };
}

export function replayAuditEvents(run: BillRun, draft: PaymentDraft | null, nowIso: string): AuditEvent[] {
  const events: AuditEvent[] = [
    {
      at: nowIso,
      billId: run.billId,
      actor: "system",
      action: "check-replayed",
      detail: "Today's free AI budget is nearly used up, so this shows the result of an earlier live check of the same bill.",
    },
  ];
  if (draft) {
    events.push({
      at: nowIso,
      billId: run.billId,
      actor: "system",
      action: "payment-drafted",
      detail: `Lined up a payment of the verified amount to ${draft.vendorName}'s account on file (ending ${draft.accountLast4}). It waits for your signature.`,
    });
  }
  return events;
}

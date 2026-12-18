/**
 * Replaying a seeded bill's latest live run (budget-aware replay, design section 3). OWNER: UI module.
 *
 * A replayed run was recorded in someone else's session, so its payment draft (if any) can't be
 * reused: drafts are HMAC-bound to the session. For a replayed 'ready' run we create a fresh draft
 * for THIS session under the same rules the agent's gated payment tool enforces: the lane is
 * 'ready', the payee is a vendor on file, the amount is the verified bill total, and the account is
 * the vendor's account on file (and the bill's own account, if it printed one, is that account too).
 */
import { randomBytes } from "node:crypto";
import type { AuditEvent, BillRun, PaymentDraft, Vendor } from "@/lib/domain/types";
import { signDraft } from "@/lib/platform/signing";

/** The stored live run, relabelled as a replay for this session. */
export function relabelRunAsReplay(storedRun: BillRun, nowIso: string): BillRun {
  return { ...storedRun, mode: "replay", startedAt: nowIso };
}

/** Why a replayed run gets no draft, or null when it qualifies for one. */
export function explainWhyReplayGetsNoDraft(run: BillRun, vendor: Vendor | null): string | null {
  const { report } = run;
  if (run.status !== "done") return "the earlier check didn't finish";
  if (report.decision.lane !== "ready" || report.decision.signTier === null) return "the bill isn't ready to sign";
  if (vendor === null || report.vendorId !== vendor.id) return "the supplier isn't on file";
  if (report.accountFingerprint !== null && report.accountFingerprint !== vendor.bankOnFile.fingerprint) {
    return "the bill asks to be paid into an account that isn't the one on file";
  }
  if (!Number.isSafeInteger(report.amountCents) || report.amountCents <= 0) return "the amount isn't a valid total";
  return null;
}

export function createDraftForReplayedRun(opts: {
  sessionId: string;
  run: BillRun;
  vendor: Vendor | null;
  nowIso: string;
  draftId?: string;
}): PaymentDraft | null {
  const { run, vendor, sessionId, nowIso } = opts;
  if (explainWhyReplayGetsNoDraft(run, vendor) !== null || vendor === null) return null;
  const signTier = run.report.decision.signTier;
  if (signTier === null) return null;

  const binding = {
    id: opts.draftId ?? `draft-${run.billId}-${randomBytes(4).toString("hex")}`,
    billId: run.billId,
    vendorId: vendor.id,
    amountCents: run.report.amountCents,
    accountFingerprint: vendor.bankOnFile.fingerprint,
  };
  return {
    ...binding,
    vendorName: vendor.name,
    accountLast4: vendor.bankOnFile.accountLast4,
    signTier,
    createdAt: nowIso,
    status: "awaiting-signature",
    token: signDraft(sessionId, binding),
  };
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

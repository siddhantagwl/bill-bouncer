/**
 * Runs checked somewhere else, brought up to date with THIS session's payments. OWNER: agent module.
 *
 * - A replayed seeded run (budget-aware replay, design section 3) was recorded in another
 *   session. Drafts are HMAC-bound to the session, so it needs a fresh draft for this session.
 * - Bills are checked in parallel, so by the time a run is saved (under the session lock) another
 *   bill's payment may have been saved meanwhile.
 *
 * Both re-run the session-dependent checks (`recheckRunAgainstSessionDrafts`), and a draft goes
 * through exactly the gate the agent's queue_payment_for_signature tool goes through
 * (`decidePaymentGate`): the lane is 'ready', the payee is a supplier on file, no standing draft
 * exists for the bill, no other bill in the session has a payment for the same invoice or about
 * the same amount to the same supplier, the amount is the checked total, and every account on the
 * bill is the account on file.
 */
import { randomBytes } from "node:crypto";
import { decidePaymentGate } from "@/lib/agent/policy";
import { collectBillAccounts, recheckReportAgainstSessionDrafts } from "@/lib/checks";
import type { BillRun, PaymentDraft } from "@/lib/domain/types";
import { getVendor } from "@/lib/seed";
import { createSignedPaymentDraft, describePaymentBillFacts } from "./payment-drafts";

export type VerifiedRunDraftResult = { draft: PaymentDraft; refusal: null } | { draft: null; refusal: string };

export function buildDraftForVerifiedRun(opts: {
  sessionId: string;
  run: BillRun;
  /** Every draft already in the session. */
  existingDrafts: readonly PaymentDraft[];
  nowIso: string;
  /** For deterministic tests; a random id otherwise. */
  draftId?: string;
}): VerifiedRunDraftResult {
  const { run } = opts;
  if (run.status !== "done") return { draft: null, refusal: "Not allowed: the earlier check didn't finish." };
  const vendor = run.report.vendorId ? getVendor(run.report.vendorId) : null;
  // The gate checks the requested account against the account on file; a replay always asks for that one.
  const request = { amountCents: run.report.amountCents, accountFingerprint: vendor?.bankOnFile.fingerprint ?? "" };
  const decision = decidePaymentGate(request, {
    billId: run.billId,
    report: run.report,
    billAccounts: collectBillAccounts(run.intake, run.extracted),
    invoiceNumber: run.extracted?.invoiceNumber ?? null,
    draftThisRun: null,
    sessionDrafts: opts.existingDrafts,
  });
  if (!decision.approved) return { draft: null, refusal: decision.reason };

  const draft = createSignedPaymentDraft({
    sessionId: opts.sessionId,
    draftId: opts.draftId ?? `draft-${run.billId}-${randomBytes(4).toString("hex")}`,
    billId: run.billId,
    vendor: decision.vendor,
    amountCents: run.report.amountCents,
    signTier: run.report.decision.signTier ?? "individual",
    createdAt: opts.nowIso,
    billFacts: describePaymentBillFacts({ extracted: run.extracted, report: run.report, poMatch: run.agent.poMatch }),
  });
  return { draft, refusal: null };
}

/**
 * The run with "Does it match what we ordered?" and "Have we already paid this?" checked again
 * against the session's other payments: the same invoice lined up for another bill blocks it;
 * about the same amount, an order already used up by other bills, or one regular bill too many
 * holds it in "Needs a look". The card's summary then says what really happened. Never lowers the
 * lane. Returns the run unchanged when nothing new fired.
 */
export function recheckRunAgainstSessionDrafts(run: BillRun, existingDrafts: readonly PaymentDraft[]): BillRun {
  const report = recheckReportAgainstSessionDrafts({
    billId: run.billId,
    intake: run.intake,
    extracted: run.extracted,
    poMatch: run.agent.poMatch?.verified ? run.agent.poMatch : null,
    report: run.report,
    sessionDrafts: existingDrafts,
  });
  if (report === run.report) return run;
  const firstNewReason = report.decision.reasons[run.report.decision.reasons.length];
  if (!firstNewReason) return { ...run, report };
  // The stored summary may say a payment was lined up; say what really happened instead.
  return { ...run, report, agent: { ...run.agent, summary: `${firstNewReason.text} Nothing new was lined up for payment.` } };
}

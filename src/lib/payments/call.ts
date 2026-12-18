/**
 * Simulated call-back to the supplier at the number ON FILE (never a number taken from the bill).
 * Scripted outcomes. OWNER: agent module.
 */
import { formatCents } from "@/lib/domain/money";
import type { AuditEvent, BillRun, CallOutcome, IncomingBill, LaneDecision, ScamKind, SessionState, Vendor } from "@/lib/domain/types";
import { parseEmailSender } from "@/lib/intake/sender";
import { findSupplierOnFileToContact, type SupplierOnFileToContact } from "./contact";

export const CALL_FRAUD_RULE_ID = "R-CALL-FRAUD";

const SCAM_KINDS: ReadonlySet<ScamKind> = new Set(["bank-change", "lookalike-sender", "duplicate", "fake-vendor", "hidden-instructions", "boss-urgency"]);
/** A duplicate is a real supplier's real bill sent twice: they confirm it, it's just already paid. */
const KINDS_THE_SUPPLIER_DISOWNS: ReadonlySet<string> = new Set([...SCAM_KINDS].filter((kind) => kind !== "duplicate"));

interface ScriptedCall {
  verdict: CallOutcome["verdict"];
  transcript: string;
}

function printedVendorName(bill: IncomingBill, run: BillRun | null): string | null {
  return run?.extracted?.vendorName ?? bill.label?.expected.vendorName ?? bill.offlineExtraction?.vendorName ?? null;
}

/** The bill asks for an account that isn't the one on file (as the check engine saw it). */
function billAccountDiffersFromFile(run: BillRun | null, vendor: Vendor): boolean {
  if (!run) return false;
  const { accountFingerprint, accountLast4 } = run.report;
  if (accountFingerprint) return accountFingerprint !== vendor.bankOnFile.fingerprint;
  return accountLast4 !== null && accountLast4 !== vendor.bankOnFile.accountLast4;
}

function notOnFileTranscript(name: string | null): string {
  const who = name ? `no ${name}` : "no such supplier";
  return `There's ${who} on file, so there's no trusted number to call. Treat it as a scam.`;
}

/** Seed and eval bills: the label's call script; the verdict follows the bill's ground truth. */
function scriptLabeledCall(bill: IncomingBill, amountText: string): ScriptedCall {
  const label = bill.label!;
  if (KINDS_THE_SUPPLIER_DISOWNS.has(label.kind)) return { verdict: "confirmed-fraud", transcript: label.callScript ?? "We never sent that, and our bank details haven't changed. Thanks for checking." };
  return {
    verdict: "confirmed-legit",
    transcript: label.callScript ?? `Yes, that ${amountText} bill is ours, and the bank account you have on file is still the right one.`,
  };
}

/** Visitor bills: an imitation or a different account -> fraud; otherwise the supplier confirms. */
function scriptVisitorCall(run: BillRun | null, contact: SupplierOnFileToContact, amountText: string): ScriptedCall {
  if (contact.relation === "imitated") {
    return { verdict: "confirmed-fraud", transcript: `We never sent that. That email isn't from us, and our bank details haven't changed. Thanks for checking.` };
  }
  if (billAccountDiffersFromFile(run, contact.vendor)) {
    return { verdict: "confirmed-fraud", transcript: "That's not our account. We haven't changed banks, so please don't pay it. Thanks for checking." };
  }
  return { verdict: "confirmed-legit", transcript: `Yes, that ${amountText} bill is ours, and the bank account you have on file is still the right one.` };
}

function blockDecisionAfterFraudCall(decision: LaneDecision, vendor: Vendor): LaneDecision {
  const text = `${vendor.name} told us on the phone, at ${vendor.contact.phone} (the number on file), that this bill isn't theirs. Don't pay it.`;
  return { lane: "blocked", reasons: [{ ruleId: CALL_FRAUD_RULE_ID, text }, ...decision.reasons], signTier: null, poHold: false };
}

export function callSupplier(state: SessionState, bill: IncomingBill, now: string): { state: SessionState; outcome: CallOutcome } {
  const run = state.runs[bill.id] ?? null;
  const contact = findSupplierOnFileToContact({
    vendorId: run?.report.vendorId ?? null,
    sender: run?.intake.sender ?? parseEmailSender(bill.email),
    printedVendorName: printedVendorName(bill, run),
  });
  const amountText = run ? formatCents(run.report.amountCents) : "latest";
  const audit: AuditEvent[] = [];

  if (!contact) {
    const transcript = bill.label?.callScript ?? notOnFileTranscript(printedVendorName(bill, run));
    const outcome: CallOutcome = { billId: bill.id, phone: null, transcript, verdict: "not-on-file", at: now };
    audit.push({ at: now, billId: bill.id, actor: "owner", action: "call-not-possible", detail: `Tried to call the supplier, but there's no supplier on file for this bill, so there's no trusted number to call.` });
    return { state: { ...state, calls: [...state.calls, outcome], audit: [...state.audit, ...audit] }, outcome };
  }

  const { vendor } = contact;
  const script = bill.label ? scriptLabeledCall(bill, amountText) : scriptVisitorCall(run, contact, amountText);
  const outcome: CallOutcome = { billId: bill.id, phone: vendor.contact.phone, transcript: script.transcript, verdict: script.verdict, at: now };
  audit.push({
    at: now,
    billId: bill.id,
    actor: "owner",
    action: "supplier-called",
    detail: `Called ${vendor.name} at ${vendor.contact.phone}, the number on file. They said: "${script.transcript}"`,
  });

  let runs = state.runs;
  let drafts = state.drafts;
  if (script.verdict === "confirmed-fraud") {
    if (run) {
      runs = { ...state.runs, [bill.id]: { ...run, report: { ...run.report, decision: blockDecisionAfterFraudCall(run.report.decision, vendor) } } };
      audit.push({ at: now, billId: bill.id, actor: "system", action: "lane-changed", detail: `Moved to "Don't pay": ${vendor.name} confirmed this bill isn't from them.` });
    }
    const cancelled = drafts.filter((draft) => draft.billId === bill.id && draft.status === "awaiting-signature");
    if (cancelled.length > 0) {
      drafts = drafts.map((draft) => (cancelled.includes(draft) ? { ...draft, status: "rejected" as const } : draft));
      audit.push({ at: now, billId: bill.id, actor: "system", action: "payment-cancelled", detail: "The payment waiting for a signature on this bill was cancelled." });
    }
  }

  return { state: { ...state, runs, drafts, calls: [...state.calls, outcome], audit: [...state.audit, ...audit] }, outcome };
}

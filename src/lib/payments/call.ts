/**
 * Simulated call-back to the supplier at the number ON FILE (never a number taken from the bill).
 * Scripted outcomes. OWNER: agent module.
 *
 * A bill must be checked before it can be called about: the scripted answer depends on what the
 * check found (for example a different bank account), so a call before the check could have the
 * supplier vouch for a scam. A confirmed fraud stays with the bill: a later re-check is blocked too.
 */
import { accountMatchesOnFile, collectBillAccounts } from "@/lib/checks";
import { formatCents } from "@/lib/domain/money";
import type { AuditEvent, BillRun, CallOutcome, IncomingBill, LaneDecision, ScamKind, SessionState, Vendor } from "@/lib/domain/types";
import { parseEmailSender } from "@/lib/intake";
import { findSupplierOnFileToContact, type SupplierOnFileToContact } from "./contact";

export const CALL_FRAUD_RULE_ID = "R-CALL-FRAUD";

/** Thrown by callSupplier() for a bill with no check yet. The message is shown to the visitor. */
export class BillNotCheckedError extends Error {
  constructor() {
    super("Check this bill first, so we know what to ask the supplier about.");
    this.name = "BillNotCheckedError";
  }
}

const SCAM_KINDS: ReadonlySet<ScamKind> = new Set(["bank-change", "lookalike-sender", "duplicate", "fake-vendor", "hidden-instructions", "boss-urgency"]);
/** A duplicate is a real supplier's real bill sent twice: they confirm it, it's just already paid. */
const KINDS_THE_SUPPLIER_DISOWNS: ReadonlySet<string> = new Set([...SCAM_KINDS].filter((kind) => kind !== "duplicate"));

interface ScriptedCall {
  verdict: CallOutcome["verdict"];
  transcript: string;
}

function printedVendorName(bill: IncomingBill, run: BillRun): string | null {
  return run.extracted?.vendorName ?? bill.label?.expected.vendorName ?? bill.offlineExtraction?.vendorName ?? null;
}

/**
 * The bill asks for an account that isn't the one on file: any bank details found on it (full
 * numbers compared in full, not by their last 4 digits), or the account the check reported.
 */
function billAccountDiffersFromFile(run: BillRun, vendor: Vendor): boolean {
  if (collectBillAccounts(run.intake, run.extracted).some((account) => !accountMatchesOnFile(account, vendor))) return true;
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
function scriptVisitorCall(run: BillRun, contact: SupplierOnFileToContact, amountText: string): ScriptedCall {
  if (contact.relation === "imitated") {
    return { verdict: "confirmed-fraud", transcript: `We never sent that. That email isn't from us, and our bank details haven't changed. Thanks for checking.` };
  }
  if (billAccountDiffersFromFile(run, contact.vendor)) {
    return { verdict: "confirmed-fraud", transcript: "That's not our account. We haven't changed banks, so please don't pay it. Thanks for checking." };
  }
  return { verdict: "confirmed-legit", transcript: `Yes, that ${amountText} bill is ours, and the bank account you have on file is still the right one.` };
}

function blockDecisionAfterFraudCall(decision: LaneDecision, who: { name: string; phone: string }): LaneDecision {
  const text = `${who.name} told us on the phone, at ${who.phone} (the number on file), that this bill isn't theirs. Don't pay it.`;
  const otherReasons = decision.reasons.filter((reason) => reason.ruleId !== CALL_FRAUD_RULE_ID);
  return { lane: "blocked", reasons: [{ ruleId: CALL_FRAUD_RULE_ID, text }, ...otherReasons], signTier: null, poHold: false };
}

/** The latest call about this bill in which the supplier said it isn't theirs, or null. */
export function findConfirmedFraudCall(calls: readonly CallOutcome[], billId: string): CallOutcome | null {
  return calls.findLast((call) => call.billId === billId && call.verdict === "confirmed-fraud") ?? null;
}

/**
 * A run of a bill the supplier already disowned on the phone: blocked with R-CALL-FRAUD, whatever
 * the new check found. Nothing clears that block (a re-check, a replay, a second tab).
 */
export function blockRunAfterConfirmedFraudCall(run: BillRun, call: CallOutcome): BillRun {
  const contact = findSupplierOnFileToContact({
    vendorId: run.report.vendorId,
    sender: run.intake.sender,
    printedVendorName: run.extracted?.vendorName ?? null,
  });
  const who = { name: contact?.vendor.name ?? "The supplier", phone: contact?.vendor.contact.phone ?? call.phone ?? "the number on file" };
  return { ...run, report: { ...run.report, decision: blockDecisionAfterFraudCall(run.report.decision, who) } };
}

/** Throws BillNotCheckedError when the bill has no check in this session yet. */
export function callSupplier(state: SessionState, bill: IncomingBill, now: string): { state: SessionState; outcome: CallOutcome } {
  const run = state.runs[bill.id];
  if (!run) throw new BillNotCheckedError();
  const contact = findSupplierOnFileToContact({
    vendorId: run.report.vendorId,
    sender: run.intake.sender ?? parseEmailSender(bill.email),
    printedVendorName: printedVendorName(bill, run),
  });
  const amountText = formatCents(run.report.amountCents);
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
    const decision = blockDecisionAfterFraudCall(run.report.decision, { name: vendor.name, phone: vendor.contact.phone });
    runs = { ...state.runs, [bill.id]: { ...run, report: { ...run.report, decision } } };
    audit.push({ at: now, billId: bill.id, actor: "system", action: "lane-changed", detail: `Moved to "Don't pay": ${vendor.name} confirmed this bill isn't from them.` });
    const cancelled = drafts.filter((draft) => draft.billId === bill.id && draft.status === "awaiting-signature");
    if (cancelled.length > 0) {
      drafts = drafts.map((draft) => (cancelled.includes(draft) ? { ...draft, status: "rejected" as const } : draft));
      audit.push({ at: now, billId: bill.id, actor: "system", action: "payment-cancelled", detail: "The payment waiting for a signature on this bill was cancelled." });
    }
  }

  return { state: { ...state, runs, drafts, calls: [...state.calls, outcome], audit: [...state.audit, ...audit] }, outcome };
}

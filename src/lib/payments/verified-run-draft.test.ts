import { beforeAll, describe, expect, it } from "vitest";
import { decidePaymentGate } from "@/lib/agent/policy";
import type { BillRun, PaymentDraft, SessionState } from "@/lib/domain/types";
import { verifyDraft } from "@/lib/platform/signing";
import { getVendor } from "@/lib/seed";
import { DUPLICATE_PAYMENT_RULE_ID } from "./payment-drafts";
import { PAYMENTS_TEST_NOW, PAYMENTS_TEST_SESSION_ID, sessionWithCheckedInboxBills } from "./test-support";
import { buildDraftForVerifiedRun, recheckRunAgainstSessionDrafts } from "./verified-run-draft";

let checked: SessionState;

beforeAll(async () => {
  checked = await sessionWithCheckedInboxBills(["bill-01", "bill-06"]);
});

function harborRun(): BillRun {
  return structuredClone(checked.runs["bill-01"]);
}

function draftOf(billId: string): PaymentDraft {
  const draft = checked.drafts.find((candidate) => candidate.billId === billId);
  if (!draft) throw new Error(`no draft for ${billId}`);
  return draft;
}

/** Another bill's payment of the same amount to the same supplier, for some other invoice and order. */
function samePaymentForAnotherBill(billId: string, status: PaymentDraft["status"] = "awaiting-signature"): PaymentDraft {
  return { ...draftOf("bill-01"), id: `draft-${billId}`, billId, status, billFacts: { invoiceNumber: "INV-HM-99999", poId: null, poQtyBySku: {} } };
}

function build(run: BillRun, existingDrafts: PaymentDraft[], sessionId = "sess-replay") {
  return buildDraftForVerifiedRun({ sessionId, run, existingDrafts, nowIso: PAYMENTS_TEST_NOW, draftId: "draft-replay" });
}

describe("buildDraftForVerifiedRun", () => {
  it("drafts the checked amount to the account on file, bound to this session", () => {
    const harbor = getVendor("v-harbor")!;
    const { draft, refusal } = build(harborRun(), []);
    expect(refusal).toBeNull();
    expect(draft).toMatchObject({
      id: "draft-replay",
      billId: "bill-01",
      vendorId: "v-harbor",
      amountCents: 841_200,
      accountFingerprint: harbor.bankOnFile.fingerprint,
      accountLast4: harbor.bankOnFile.accountLast4,
      signTier: "individual",
      status: "awaiting-signature",
      createdAt: PAYMENTS_TEST_NOW,
    });
    expect(verifyDraft("sess-replay", draft!, draft!.token)).toBe(true);
    expect(verifyDraft(PAYMENTS_TEST_SESSION_ID, draft!, draft!.token)).toBe(false);
  });

  it("gives the same answer as the agent's payment gate, because it is that gate", () => {
    const run = harborRun();
    const existingDrafts = [{ ...draftOf("bill-01"), billId: "cb-upload" }];
    const gate = decidePaymentGate(
      { amountCents: run.report.amountCents, accountFingerprint: getVendor("v-harbor")!.bankOnFile.fingerprint },
      {
        billId: run.billId,
        report: run.report,
        billAccounts: run.intake.accounts,
        invoiceNumber: run.extracted?.invoiceNumber ?? null,
        draftThisRun: null,
        sessionDrafts: existingDrafts,
      },
    );
    expect(gate.approved).toBe(false);
    expect(build(run, existingDrafts)).toEqual({ draft: null, refusal: gate.reason });
  });

  it("refuses a second draft for the same bill", () => {
    expect(build(harborRun(), [draftOf("bill-01")]).refusal).toContain("a payment for this bill is already lined up");
  });

  it.each<PaymentDraft["status"]>(["awaiting-signature", "scheduled"])(
    "refuses when another bill already has a payment of the same amount to the same supplier (%s)",
    (status) => {
      expect(build(harborRun(), [samePaymentForAnotherBill("cb-earlier", status)]).refusal).toBe(
        "Not allowed: A payment of $8,412.00 to Harbor Mechanical Supply is already lined up or scheduled. Check this isn't the same bill twice.",
      );
    },
  );

  it("refuses when another bill already has a payment for the same invoice number, whatever its amount", () => {
    const copy: PaymentDraft = { ...draftOf("bill-01"), id: "draft-copy", billId: "cb-copy", amountCents: 841_100, status: "scheduled" };
    expect(build(harborRun(), [copy]).refusal).toBe(
      "Not allowed: Yes: a payment for invoice INV-HM-20931 from Harbor Mechanical Supply ($8,411.00) is already signed and scheduled. Don't pay it twice.",
    );
  });

  it("refuses runs that aren't ready, didn't finish, or name an account that isn't on file", () => {
    expect(build(checked.runs["bill-06"], []).refusal).toMatch(/not "Ready to sign"/);

    const failed = { ...harborRun(), status: "error" as const };
    expect(build(failed, []).refusal).toMatch(/didn't finish/);

    const otherAccount = harborRun();
    otherAccount.report.accountFingerprint = "ffffffffffffffff";
    otherAccount.report.accountLast4 = "9921";
    expect(build(otherAccount, []).refusal).toContain("(ending 9921) that isn't the one on file");
  });
});

describe("recheckRunAgainstSessionDrafts", () => {
  it("moves a ready run to 'Needs a look' with the plain reason when the same payment exists for another bill", () => {
    const held = recheckRunAgainstSessionDrafts(harborRun(), [samePaymentForAnotherBill("cb-earlier", "scheduled")]);
    expect(held.report.decision.lane).toBe("review");
    expect(held.report.decision.signTier).toBeNull();
    expect(held.report.decision.reasons.at(-1)).toEqual({
      ruleId: DUPLICATE_PAYMENT_RULE_ID,
      text: "A payment of $8,412.00 to Harbor Mechanical Supply is already lined up or scheduled. Check this isn't the same bill twice.",
    });
    expect(held.agent.summary).toContain("Nothing new was lined up for payment.");
  });

  it("blocks a ready run when another bill's payment is for the same invoice number", () => {
    const copy: PaymentDraft = { ...draftOf("bill-01"), id: "draft-copy", billId: "cb-copy", amountCents: 841_100 };
    const blocked = recheckRunAgainstSessionDrafts(harborRun(), [copy]);
    expect(blocked.report.decision.lane).toBe("blocked");
    expect(blocked.report.checks.find((check) => check.id === "not-paid-before")?.ruleId).toBe("R-DUP-INVOICE");
  });

  it("holds a ready run when other bills' payments already use up its order", () => {
    const sameOrder: PaymentDraft = { ...samePaymentForAnotherBill("cb-order"), amountCents: 800_000, billFacts: { invoiceNumber: "INV-HM-99998", poId: "PO-1042", poQtyBySku: {} } };
    const held = recheckRunAgainstSessionDrafts(harborRun(), [sameOrder]);
    expect(held.report.decision.lane).toBe("review");
    expect(held.report.decision.reasons.at(-1)?.ruleId).toBe("R-PO-OVER");
  });

  it("leaves the run alone for its own draft, a rejected one, or a blocked run", () => {
    const run = harborRun();
    expect(recheckRunAgainstSessionDrafts(run, [draftOf("bill-01")])).toBe(run);
    expect(recheckRunAgainstSessionDrafts(run, [{ ...draftOf("bill-01"), billId: "cb-x", status: "rejected" }])).toBe(run);
    const blocked = checked.runs["bill-06"];
    const stillBlocked = recheckRunAgainstSessionDrafts(blocked, [samePaymentForAnotherBill("cb-x")]);
    expect(stillBlocked.report.decision.lane).toBe("blocked");
  });
});

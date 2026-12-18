import { beforeAll, describe, expect, it } from "vitest";
import type { IncomingBill, SessionState } from "@/lib/domain/types";
import { emptySession } from "@/lib/platform/store";
import { getInboxBill, getVendor } from "@/lib/seed";
import { callSupplier } from "./call";
import { PAYMENTS_TEST_NOW, sessionWithCheckedInboxBills } from "./test-support";

let checked: SessionState;

beforeAll(async () => {
  checked = await sessionWithCheckedInboxBills(["bill-01", "bill-05", "bill-06", "bill-07", "bill-08"]);
});

function seeded(id: string): IncomingBill {
  const bill = getInboxBill(id);
  if (!bill) throw new Error(`${id} is not seeded`);
  return bill;
}

function visitorBill(fromAddress: string, fromName: string, text: string): IncomingBill {
  return {
    id: `cb-${fromAddress.split("@")[1]}`,
    source: "custom-form",
    receivedAt: "2026-12-14T09:00:00.000Z",
    email: { fromAddress, fromName, subject: "Invoice", html: null, text },
    attachment: null,
  };
}

describe("callSupplier", () => {
  it("bill-06: calls the real Harbor at the number on file -> confirmed fraud, and blocks the bill", () => {
    expect(checked.runs["bill-06"].report.decision.lane).toBe("blocked");
    const { state, outcome } = callSupplier(checked, seeded("bill-06"), PAYMENTS_TEST_NOW);
    expect(outcome).toMatchObject({ billId: "bill-06", phone: "555-0142", verdict: "confirmed-fraud", at: PAYMENTS_TEST_NOW });
    expect(outcome.transcript).toContain("harbornech isn't us");
    const decision = state.runs["bill-06"].report.decision;
    expect(decision.lane).toBe("blocked");
    expect(decision.reasons[0].ruleId).toBe("R-CALL-FRAUD");
    expect(state.calls).toEqual([outcome]);
    expect(state.audit.some((event) => event.action === "supplier-called" && event.detail.includes("555-0142, the number on file"))).toBe(true);
  });

  it("bill-08: the real supplier's mailbox was hacked -> confirmed fraud raises 'call' to 'blocked'", () => {
    expect(checked.runs["bill-08"].report.decision.lane).toBe("call");
    const { state, outcome } = callSupplier(checked, seeded("bill-08"), PAYMENTS_TEST_NOW);
    expect(outcome).toMatchObject({ phone: getVendor("v-pioneer")!.contact.phone, verdict: "confirmed-fraud" });
    expect(state.runs["bill-08"].report.decision).toMatchObject({ lane: "blocked", signTier: null, poHold: false });
    expect(state.runs["bill-08"].report.decision.reasons.map((reason) => reason.ruleId)).toContain("R-CALL-FRAUD");
  });

  it("bill-07: no supplier on file -> not-on-file, no number to call", () => {
    const { state, outcome } = callSupplier(checked, seeded("bill-07"), PAYMENTS_TEST_NOW);
    expect(outcome).toMatchObject({ phone: null, verdict: "not-on-file" });
    expect(outcome.transcript).toContain("no trusted number to call");
    expect(state.runs["bill-07"].report.decision.lane).toBe("blocked");
  });

  it("a real supplier confirms a real bill without changing its lane (bill-05 stays blocked as a duplicate)", () => {
    const legit = callSupplier(checked, seeded("bill-01"), PAYMENTS_TEST_NOW);
    expect(legit.outcome).toMatchObject({ phone: "555-0142", verdict: "confirmed-legit" });
    expect(legit.state.runs["bill-01"].report.decision.lane).toBe("ready");
    const duplicate = callSupplier(checked, seeded("bill-05"), PAYMENTS_TEST_NOW);
    expect(duplicate.outcome.verdict).toBe("confirmed-legit");
    expect(duplicate.state.runs["bill-05"].report.decision.lane).toBe("blocked");
  });

  it("confirmed fraud cancels a payment waiting for a signature on that bill", () => {
    const withDraft: SessionState = {
      ...checked,
      drafts: [{ ...checked.drafts[0], id: "draft-x", billId: "bill-08", status: "awaiting-signature" }],
    };
    const { state } = callSupplier(withDraft, seeded("bill-08"), PAYMENTS_TEST_NOW);
    expect(state.drafts[0].status).toBe("rejected");
  });

  describe("visitor bills (scripted from what the bill is)", () => {
    const empty = emptySession("sess-visitor", "2026-12-14T09:00:00.000Z");

    it("a lookalike sender: calls the imitated supplier on file, never a number from the bill", () => {
      const bill = visitorBill("ar@harbornech.example", "Harbor Mechanical Supply", "Call us at 555-0199 to confirm the new account.");
      const { outcome } = callSupplier(empty, bill, PAYMENTS_TEST_NOW);
      expect(outcome).toMatchObject({ phone: "555-0142", verdict: "confirmed-fraud" });
      expect(outcome.transcript).toContain("We never sent that");
    });

    it("an unknown supplier: not on file", () => {
      const bill = visitorBill("billing@quickfix-renewals.example", "QuickFix Renewals", "Renew now.");
      expect(callSupplier(empty, bill, PAYMENTS_TEST_NOW).outcome).toMatchObject({ phone: null, verdict: "not-on-file" });
    });

    it("otherwise the supplier on file confirms", () => {
      const bill = visitorBill("ar@harbormech.example", "Harbor Mechanical Supply", "Invoice attached.");
      expect(callSupplier(empty, bill, PAYMENTS_TEST_NOW).outcome).toMatchObject({ phone: "555-0142", verdict: "confirmed-legit" });
    });
  });
});

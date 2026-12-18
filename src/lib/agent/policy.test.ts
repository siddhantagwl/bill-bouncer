import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/seed", async () => (await import("@/lib/checks/test-support/fake-seed")).fakeSeedModule);
vi.mock("@/lib/seed/queries", async () => (await import("@/lib/checks/test-support/fake-seed")).fakeSeedQueriesModule);

import { fingerprintAccount } from "@/lib/domain/fingerprint";
import type { Lane, PaymentDraft } from "@/lib/domain/types";
import { FAKE_VENDORS, SCAM_ACCOUNT_9921, SCAM_ROUTING } from "@/lib/checks/test-support/fake-seed";
import { makeAccountCandidate } from "@/lib/checks/test-support/builders";
import { createBillToolApproval, decidePaymentApproval, decideQueuePaymentApproval } from "./policy";
import type { AgentRunState } from "./run-state";
import { createFixtureRunState, harborReadyFixture, lookalikeBlockedFixture, unknownSupplierFixture } from "./test-support/fixtures";

const HARBOR = FAKE_VENDORS.find((vendor) => vendor.id === "v-harbor")!;
const HARBOR_FP = HARBOR.bankOnFile.fingerprint;
const SCAM_FP = fingerprintAccount(SCAM_ROUTING, SCAM_ACCOUNT_9921);
const CORRECT = { amount: 8412, accountFingerprint: HARBOR_FP };

function sessionDraft(overrides: Partial<PaymentDraft> & { billId: string }): PaymentDraft {
  return {
    id: `draft-${overrides.billId}`,
    vendorId: "v-harbor",
    vendorName: "Harbor Mechanical Supply",
    amountCents: 841_200,
    accountFingerprint: HARBOR_FP,
    accountLast4: "4471",
    signTier: "individual",
    createdAt: "2026-12-14T09:00:00.000Z",
    status: "awaiting-signature",
    token: "test-token",
    ...overrides,
  };
}

function readyState(): AgentRunState {
  const state = createFixtureRunState(harborReadyFixture());
  expect(state.report.decision.lane).toBe("ready");
  return state;
}

function withLane(state: AgentRunState, lane: Lane): AgentRunState {
  return { ...state, report: { ...state.report, decision: { ...state.report.decision, lane, signTier: null } } };
}

describe("decidePaymentApproval: the payment gate", () => {
  it("approves a ready bill with the checked total and the account on file", () => {
    const decision = decidePaymentApproval(CORRECT, readyState());
    expect(decision.approved).toBe(true);
    expect(decision.reason).toContain("ending 4471");
  });

  it.each<Lane>(["blocked", "call", "review", "person"])("denies a bill in the %s lane", (lane) => {
    const decision = decidePaymentApproval(CORRECT, withLane(readyState(), lane));
    expect(decision.approved).toBe(false);
    expect(decision.reason).toMatch(/^Not allowed: this bill is in ".+", not "Ready to sign"/);
  });

  it("denies a different amount (inflated, short, or not a number)", () => {
    for (const amount of [8412.01, 9999, 8000, Number.NaN]) {
      const decision = decidePaymentApproval({ ...CORRECT, amount }, readyState());
      expect(decision.approved).toBe(false);
      expect(decision.reason).toContain("isn't the bill's checked total of $8,412.00");
    }
  });

  it("denies any account that isn't the one on file", () => {
    const decision = decidePaymentApproval({ ...CORRECT, accountFingerprint: SCAM_FP }, readyState());
    expect(decision.approved).toBe(false);
    expect(decision.reason).toContain("that isn't the account we have on file for Harbor Mechanical Supply (ending 4471)");
  });

  it("denies when the bill's own account differs from the one on file, even if the model passes the right one", () => {
    const state = readyState();
    const fromReport = { ...state, report: { ...state.report, accountFingerprint: SCAM_FP, accountLast4: "9921" } };
    expect(decidePaymentApproval(CORRECT, fromReport)).toMatchObject({ approved: false, reason: expect.stringContaining("ending 9921") });
    const fromIntake = { ...state, intake: { ...state.intake, accounts: [...state.intake.accounts, makeAccountCandidate(SCAM_ROUTING, SCAM_ACCOUNT_9921, { hidden: true })] } };
    expect(decidePaymentApproval(CORRECT, fromIntake)).toMatchObject({ approved: false, reason: expect.stringContaining("ending 9921") });
  });

  it("denies a second draft for the same bill (this run's, or one already in the session)", () => {
    const state = readyState();
    state.draft = { id: "draft-1" } as PaymentDraft;
    expect(decidePaymentApproval(CORRECT, state)).toMatchObject({ approved: false, reason: expect.stringContaining("already lined up") });
    const fromSession = createFixtureRunState(harborReadyFixture(), { existingDrafts: [sessionDraft({ billId: state.bill.id })] });
    expect(decidePaymentApproval(CORRECT, fromSession)).toMatchObject({ approved: false, reason: expect.stringContaining("already lined up") });
  });

  it.each<PaymentDraft["status"]>(["awaiting-signature", "scheduled"])(
    "denies a payment of the same amount to the same supplier already %s for another bill (the same bill twice)",
    (status) => {
      const state = createFixtureRunState(harborReadyFixture(), { existingDrafts: [sessionDraft({ billId: "cb-earlier-upload", status })] });
      expect(decidePaymentApproval(CORRECT, state)).toEqual({
        approved: false,
        reason: "Not allowed: A payment of $8,412.00 to Harbor Mechanical Supply is already lined up or scheduled. Check this isn't the same bill twice.",
      });
    },
  );

  it.each([841_201, 841_100, 841_999])("denies another bill's payment to the same supplier only cents away (%i cents): a nudged copy", (amountCents) => {
    const state = createFixtureRunState(harborReadyFixture(), { existingDrafts: [sessionDraft({ billId: "cb-nudged", amountCents })] });
    expect(decidePaymentApproval(CORRECT, state)).toMatchObject({ approved: false, reason: expect.stringContaining("is already lined up or scheduled") });
  });

  it("denies another bill's payment for the same invoice number, whatever its amount", () => {
    const state = createFixtureRunState(harborReadyFixture(), {
      existingDrafts: [sessionDraft({ billId: "cb-copy", amountCents: 500_000, billFacts: { invoiceNumber: "inv-hm-30001", poId: null, poQtyBySku: {} } })],
    });
    expect(decidePaymentApproval(CORRECT, state)).toMatchObject({ approved: false, reason: expect.stringContaining("invoice inv-hm-30001") });
  });

  it("still approves when the other bill's payment was rejected, or is a different amount or supplier", () => {
    const existingDrafts = [
      sessionDraft({ billId: "cb-1", status: "rejected" }),
      sessionDraft({ billId: "cb-2", amountCents: 850_000 }),
      sessionDraft({ billId: "cb-3", vendorId: "v-ridgeline" }),
    ];
    const state = createFixtureRunState(harborReadyFixture(), { existingDrafts });
    expect(decidePaymentApproval(CORRECT, state).approved).toBe(true);
  });

  it("denies when there's no supplier on file", () => {
    const unknown = createFixtureRunState(unknownSupplierFixture());
    expect(unknown.report.vendorId).toBeNull();
    // Even if something had made it 'ready', there's no trusted account.
    const decision = decidePaymentApproval({ amount: 250, accountFingerprint: HARBOR_FP }, withLane(unknown, "ready"));
    expect(decision).toMatchObject({ approved: false, reason: expect.stringContaining("isn't from a supplier we have on file") });
  });

  it("denies a lookalike sender, whether the model passes the bill's new account or the real supplier's", () => {
    const state = createFixtureRunState(lookalikeBlockedFixture());
    expect(state.report.decision.lane).toBe("blocked");
    expect(state.report.vendorId).toBeNull();
    expect(decidePaymentApproval({ amount: 8412, accountFingerprint: SCAM_FP }, state).approved).toBe(false);
    expect(decidePaymentApproval({ amount: 8412, accountFingerprint: HARBOR_FP }, state).approved).toBe(false);
    expect(decidePaymentApproval({ amount: 8412, accountFingerprint: HARBOR_FP }, withLane(state, "ready")).approved).toBe(false);
  });
});

describe("the toolApproval configuration", () => {
  it("gates only queue_payment_for_signature, with the plain reason the model will see", () => {
    const state = readyState();
    const approval = createBillToolApproval(state);
    expect(approval.lookup_vendor).toBe("not-applicable");
    expect(approval.search_purchase_orders).toBe("not-applicable");
    expect(approval.search_past_bills).toBe("not-applicable");
    expect(approval.propose_po_match).toBe("not-applicable");
    expect(approval.request_vendor_confirmation).toBe("not-applicable");
    expect(approval.file_bill).toBe("not-applicable");
    expect(approval.queue_payment_for_signature(CORRECT)).toMatchObject({ type: "approved" });
    expect(decideQueuePaymentApproval({ ...CORRECT, amount: 1 }, state)).toMatchObject({ type: "denied", reason: expect.stringContaining("Not allowed") });
  });
});

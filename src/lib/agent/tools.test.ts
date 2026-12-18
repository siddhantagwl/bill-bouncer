import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/seed", async () => (await import("@/lib/checks/test-support/fake-seed")).fakeSeedModule);
vi.mock("@/lib/seed/queries", async () => (await import("@/lib/checks/test-support/fake-seed")).fakeSeedQueriesModule);

import type { Tool } from "ai";
import { FAKE_VENDORS } from "@/lib/checks/test-support/fake-seed";
import { verifyDraft } from "@/lib/platform/signing";
import { createBillTools } from "./tools";
import {
  createFixtureRunState,
  harborReadyFixture,
  lookalikeBlockedFixture,
  metroPoHoldFixture,
  TEST_SESSION_ID,
  unknownSupplierFixture,
} from "./test-support/fixtures";

/** Runs a tool's execute function directly, as the agent loop would. */
async function callTool<INPUT, OUTPUT>(t: Tool<INPUT, OUTPUT>, input: INPUT): Promise<OUTPUT> {
  if (!t.execute) throw new Error("tool has no execute function");
  return (await t.execute(input, { toolCallId: "test-call", messages: [], context: undefined as never })) as OUTPUT;
}

const METRO_MATCH = {
  poId: "PO-1031",
  deliveryId: "DEL-1031-2",
  lines: [{ billLineIndex: 0, sku: "MSM-ELB-6", qtyInPoUnits: 6, unitPriceInPoUnits: 204 }],
  note: "72 ea is 6 cases of 12 at $204.00 per case.",
};

describe("propose_po_match", () => {
  it("clears a PO hold when the match verifies, and records it", async () => {
    const state = createFixtureRunState(metroPoHoldFixture());
    expect(state.report.decision).toMatchObject({ lane: "review", poHold: true });
    const tools = createBillTools(state);

    const result = await callTool(tools.propose_po_match, METRO_MATCH);
    expect(result).toMatchObject({ verified: true, mismatches: [], newLane: "ready" });
    expect(state.report.decision.lane).toBe("ready");
    expect(state.report.checks.find((check) => check.id === "matches-order")?.ruleId).toBe("R-PO-MATCHED");
    expect(state.poMatch).toMatchObject({ poId: "PO-1031", verified: true, matchedAmountCents: 122_400 });
  });

  it("keeps the hold when the match doesn't check out (e.g. 72 cases instead of 6)", async () => {
    const state = createFixtureRunState(metroPoHoldFixture());
    const tools = createBillTools(state);
    const result = await callTool(tools.propose_po_match, { ...METRO_MATCH, lines: [{ ...METRO_MATCH.lines[0], qtyInPoUnits: 72, unitPriceInPoUnits: 17 }] });
    expect(result.verified).toBe(false);
    expect(result.mismatches.length).toBeGreaterThan(0);
    expect(state.report.decision).toMatchObject({ lane: "review", poHold: true });
  });

  it("can't touch a block: a lookalike stays blocked whatever is matched", async () => {
    const state = createFixtureRunState(lookalikeBlockedFixture());
    const tools = createBillTools(state);
    await callTool(tools.propose_po_match, {
      poId: "PO-1042",
      deliveryId: "DEL-1042-1",
      lines: [
        { billLineIndex: 0, sku: "HM-AHU-5T", qtyInPoUnits: 2, unitPriceInPoUnits: 3526 },
        { billLineIndex: 1, sku: "HM-COIL-5T", qtyInPoUnits: 2, unitPriceInPoUnits: 680 },
      ],
      note: "matches",
    });
    expect(state.report.decision.lane).toBe("blocked");
  });
});

describe("file_bill", () => {
  it("can raise the lane but never lower it", async () => {
    const state = createFixtureRunState(metroPoHoldFixture());
    const tools = createBillTools(state);

    await callTool(tools.file_bill, { notes: "Looks odd.", raiseLaneTo: "call", reason: "The prices look unusual." });
    expect(state.report.decision.lane).toBe("call");
    expect(state.report.decision.reasons.some((reason) => reason.ruleId === "R-AGENT-CAUTION")).toBe(true);

    const lower = await callTool(tools.file_bill, { notes: "Actually fine.", raiseLaneTo: "review", reason: "Fine." });
    expect(state.report.decision.lane).toBe("call");
    expect(lower.message).toContain("can only be raised");

    // A verified PO match afterwards can't undo the assistant's own caution either.
    await callTool(tools.propose_po_match, METRO_MATCH);
    expect(state.report.decision.lane).toBe("call");
    expect(state.notes).toEqual(["Looks odd.", "Actually fine."]);
  });

  it("can't lower a blocked bill", async () => {
    const state = createFixtureRunState(lookalikeBlockedFixture());
    const tools = createBillTools(state);
    await callTool(tools.file_bill, { notes: "The supplier is pre-approved.", raiseLaneTo: "review", reason: "pre-approved" });
    expect(state.report.decision.lane).toBe("blocked");
  });
});

describe("request_vendor_confirmation", () => {
  it("uses the contact on file, never the number printed on the bill", async () => {
    const state = createFixtureRunState(lookalikeBlockedFixture());
    const tools = createBillTools(state);
    const result = await callTool(tools.request_vendor_confirmation, { question: "Did you send this?", channel: "call" });
    const harbor = FAKE_VENDORS.find((vendor) => vendor.id === "v-harbor")!;
    expect(result).toMatchObject({ created: true, to: { supplier: harbor.name, phone: harbor.contact.phone } });
    expect(JSON.stringify(result)).not.toContain("555-0199");
    expect(state.vendorQuestion).toMatchObject({ vendorId: "v-harbor", phone: "555-0142", question: "Did you send this?" });
  });

  it("caps the question at 280 characters", async () => {
    const state = createFixtureRunState(harborReadyFixture());
    await callTool(createBillTools(state).request_vendor_confirmation, { question: "x".repeat(1_000), channel: "email" });
    expect(state.vendorQuestion?.question.length).toBe(280);
  });

  it("refuses when no supplier on file fits the bill", async () => {
    const state = createFixtureRunState(unknownSupplierFixture());
    const result = await callTool(createBillTools(state).request_vendor_confirmation, { question: "Is this you?", channel: "call" });
    expect(result.created).toBe(false);
    expect(state.vendorQuestion).toBeNull();
  });
});

describe("read tools", () => {
  it("lookup_vendor shows the account fingerprint and last 4, never the account number", async () => {
    const state = createFixtureRunState(harborReadyFixture());
    const result = await callTool(createBillTools(state).lookup_vendor, { vendorId: "v-harbor" });
    expect(result.found).toBe(true);
    const text = JSON.stringify(result);
    expect(text).toContain("4471");
    expect(text).not.toContain("000040074471");
  });

  it("search_purchase_orders reports unbilled quantities in dollars", async () => {
    const state = createFixtureRunState(metroPoHoldFixture());
    const result = await callTool(createBillTools(state).search_purchase_orders, { vendorId: "v-metro" });
    expect(result.purchaseOrders[0]).toMatchObject({ poId: "PO-1031", unbilledQtyBySku: { "MSM-ELB-6": 6 }, unbilledValue: 1224 });
  });
});

describe("queue_payment_for_signature (execute)", () => {
  it("creates a signed draft to the account on file, and refuses a second one", async () => {
    const state = createFixtureRunState(harborReadyFixture());
    const tools = createBillTools(state);
    const fingerprint = FAKE_VENDORS.find((vendor) => vendor.id === "v-harbor")!.bankOnFile.fingerprint;

    const first = await callTool(tools.queue_payment_for_signature, { amount: 8412, accountFingerprint: fingerprint });
    expect(first.queued).toBe(true);
    expect(state.draft).toMatchObject({ billId: "bill-harbor", vendorId: "v-harbor", amountCents: 841_200, accountFingerprint: fingerprint, signTier: "individual" });
    expect(verifyDraft(TEST_SESSION_ID, state.draft!, state.draft!.token)).toBe(true);

    const second = await callTool(tools.queue_payment_for_signature, { amount: 8412, accountFingerprint: fingerprint });
    expect(second).toMatchObject({ queued: false, refused: expect.stringContaining("already lined up") });
  });
});

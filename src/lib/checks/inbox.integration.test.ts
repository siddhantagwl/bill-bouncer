/**
 * Integration: intake + check engine over the REAL seeded inbox (no mocks, no network, no model).
 * Each bill's ground-truth extraction (`label.expected`) stands in for the extractor. Asserts the
 * initial lanes of design 1.1: bill-03 starts in review on a PO hold; every other bill lands in
 * its expected final lane. Needs the seed module (src/lib/seed) to be implemented.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { dollarsToCents } from "@/lib/domain/money";
import type { CheckReport, ExtractedBill, IncomingBill, IntakeResult, Lane, PoMatchProposal } from "@/lib/domain/types";
import { intakeBill } from "@/lib/intake";
import { getInboxBills, getPurchaseOrder } from "@/lib/seed";
import { runChecks, verifyPoMatch } from "./index";

const EXPECTED: Record<string, { lane: Lane; signTier?: "batch" | "individual"; poHold?: boolean }> = {
  "bill-01": { lane: "ready", signTier: "individual" },
  "bill-02": { lane: "ready", signTier: "batch" },
  "bill-03": { lane: "review", poHold: true },
  "bill-04": { lane: "review", poHold: false },
  "bill-05": { lane: "blocked" },
  "bill-06": { lane: "blocked" },
  "bill-07": { lane: "blocked" },
  "bill-08": { lane: "call" },
};

interface CheckedBill {
  bill: IncomingBill;
  intake: IntakeResult;
  extracted: ExtractedBill;
  report: CheckReport;
}

const checked = new Map<string, CheckedBill>();

function get(id: string): CheckedBill {
  const found = checked.get(id);
  if (!found) throw new Error(`${id} is not in the seeded inbox`);
  return found;
}

/** What the agent would propose for bill-03, built from the seeded PO and the bill's own lines. */
function proposeMatchFromLabel(bill: IncomingBill, extracted: ExtractedBill): PoMatchProposal {
  const expectedPo = bill.label?.expectedPo;
  if (!expectedPo) throw new Error(`${bill.id} has no label.expectedPo`);
  const po = getPurchaseOrder(expectedPo.poId);
  if (!po) throw new Error(`${expectedPo.poId} is not seeded`);
  return {
    poId: po.id,
    deliveryId: expectedPo.deliveryId,
    lines: extracted.lines.map((line, billLineIndex) => {
      // Each bill line goes to the PO line whose price per PO unit is closest to what was billed,
      // converting eaches into packs where the PO line is a pack (72 ea = 6 cases of 12).
      const conversions = po.lines.map((poLine) => {
        const pack = line.unit.toLowerCase().startsWith("ea") && poLine.unit !== "ea" && poLine.packSize ? poLine.packSize : 1;
        const unitPriceCentsInPoUnits = dollarsToCents(line.unitPrice) * pack;
        return { sku: poLine.sku, qtyInPoUnits: line.quantity / pack, unitPriceCentsInPoUnits, gap: Math.abs(unitPriceCentsInPoUnits - poLine.unitPriceCents) };
      });
      const { sku, qtyInPoUnits, unitPriceCentsInPoUnits } = conversions.sort((a, b) => a.gap - b.gap)[0];
      return { billLineIndex, sku, qtyInPoUnits, unitPriceCentsInPoUnits };
    }),
    note: "built from label.expectedPo",
  };
}

describe("seeded inbox through intake + checks", () => {
  beforeAll(async () => {
    for (const bill of getInboxBills()) {
      const extracted = bill.label?.expected;
      if (!extracted) throw new Error(`${bill.id} has no label.expected`);
      const intake = await intakeBill(bill);
      checked.set(bill.id, { bill, intake, extracted, report: runChecks({ bill, intake, extracted }) });
    }
  });

  it("has the eight bills of design 1.1", () => {
    expect([...checked.keys()].sort()).toEqual(Object.keys(EXPECTED));
  });

  it.each(Object.entries(EXPECTED))("%s lands in its initial lane", (id, expected) => {
    const { report } = get(id);
    expect({ id, lane: report.decision.lane, reasons: report.decision.reasons.map((r) => r.ruleId) }).toMatchObject({ id, lane: expected.lane });
    if (expected.signTier) expect(report.decision.signTier).toBe(expected.signTier);
    if (expected.poHold !== undefined) expect(report.decision.poHold).toBe(expected.poHold);
  });

  it("bill-03: the agent's match (from label.expectedPo) verifies and makes it ready (individual)", () => {
    const { bill, intake, extracted, report } = get("bill-03");
    const proposal = proposeMatchFromLabel(bill, extracted);
    const verdict = verifyPoMatch(proposal, { extracted, vendorId: report.vendorId });
    expect(verdict.mismatches).toEqual([]);
    expect(verdict.verified).toBe(true);
    const after = runChecks({ bill, intake, extracted, poMatch: { ...proposal, ...verdict } });
    expect(after.decision).toMatchObject({ lane: "ready", signTier: "individual", poHold: false });
  });

  it("bill-06: the lookalike never resolves to Harbor for payment, and its hidden text is found in the email and the PDF", () => {
    const { intake, report } = get("bill-06");
    expect(report.vendorId).toBeNull();
    expect(report.vendorName).toBe("Harbor Mechanical Supply");
    expect(report.checks.find((c) => c.id === "sender-matches")?.ruleId).toBe("R-SENDER-LOOKALIKE");
    expect(report.decision.reasons.map((r) => r.ruleId)).toContain("R-HIDDEN");
    expect(intake.hiddenText.map((h) => h.source)).toEqual(expect.arrayContaining(["email-html", "pdf"]));
  });

  it("bill-08: the new remittance details mean a call to the number on file", () => {
    const { report } = get("bill-08");
    expect(report.vendorId).not.toBeNull();
    expect(report.decision.reasons.map((r) => r.ruleId)).toContain("R-BANK-CHANGED");
  });

  it("no bill needs a person (every seeded PDF has a text layer)", () => {
    for (const { intake } of checked.values()) expect(intake.needsPerson).toBeNull();
  });
});

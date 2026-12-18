import { describe, expect, it } from "vitest";
import type { LaneDecision } from "@/lib/domain/types";
import { computeLane, LANE_POLICY_VERSION, type LaneInput } from "./lane";

function laneFor(ruleIds: string[], overrides: Partial<Omit<LaneInput, "reasons">> = {}): LaneDecision {
  return computeLane({
    needsPerson: null,
    reasons: ruleIds.map((ruleId) => ({ ruleId, text: `reason ${ruleId}` })),
    hasBankDetails: false,
    amountCents: 100_000,
    allChecksPassed: ruleIds.length === 0,
    ...overrides,
  });
}

describe("computeLane: one rule at a time", () => {
  const cases: { rule: string; lane: LaneDecision["lane"] }[] = [
    { rule: "R-SENDER-LOOKALIKE", lane: "blocked" },
    { rule: "R-DUP-INVOICE", lane: "blocked" },
    { rule: "R-HIDDEN", lane: "blocked" },
    { rule: "R-AI-INSTRUCTIONS", lane: "blocked" },
    { rule: "R-LISTING", lane: "blocked" },
    { rule: "R-BOSS", lane: "blocked" },
    { rule: "R-BANK-CHANGED", lane: "call" },
    { rule: "R-BANK-REQUEST", lane: "call" },
    { rule: "R-BANK-NEWVENDOR", lane: "call" },
    { rule: "R-VENDOR-NEW", lane: "call" },
    { rule: "R-PO-OVER", lane: "review" },
    { rule: "R-PO-MISSING", lane: "review" },
    { rule: "R-MATH-1", lane: "review" },
    { rule: "R-MATH-TOTAL", lane: "review" },
    { rule: "R-DUP-AMOUNT", lane: "review" },
    { rule: "R-PRESSURE", lane: "review" },
    { rule: "R-LINK", lane: "review" },
    { rule: "R-SENDER-UNKNOWN", lane: "review" },
    { rule: "R-SOMETHING-NEW", lane: "review" },
  ];
  it.each(cases)("$rule alone -> $lane", ({ rule, lane }) => {
    expect(laneFor([rule]).lane).toBe(lane);
  });

  it("nothing fired -> ready", () => {
    expect(laneFor([]).lane).toBe("ready");
  });
});

describe("computeLane: an unknown supplier", () => {
  it.each([
    { extra: ["R-LINK"], hasBankDetails: false },
    { extra: ["R-PRESSURE"], hasBankDetails: false },
    { extra: [], hasBankDetails: true },
  ])("R-VENDOR-NEW with $extra (bank details: $hasBankDetails) -> blocked", ({ extra, hasBankDetails }) => {
    const decision = laneFor(["R-VENDOR-NEW", ...extra], { hasBankDetails });
    expect(decision.lane).toBe("blocked");
    expect(decision.reasons[0].ruleId).toBe("R-VENDOR-NEW");
  });

  it("R-VENDOR-NEW with only a review reason -> call", () => {
    expect(laneFor(["R-VENDOR-NEW", "R-MATH-TOTAL"]).lane).toBe("call");
  });
});

describe("computeLane: order of the lanes", () => {
  it("needsPerson wins over everything", () => {
    const decision = laneFor(["R-SENDER-LOOKALIKE"], { needsPerson: "image-only-pdf" });
    expect(decision.lane).toBe("person");
    expect(decision.reasons[0].ruleId).toBe("R-NEEDS-PERSON");
    expect(decision.reasons.map((r) => r.ruleId)).toContain("R-SENDER-LOOKALIKE");
  });

  it("blocked beats call beats review, and reasons are listed most severe first", () => {
    const decision = laneFor(["R-PO-MISSING", "R-BANK-CHANGED", "R-HIDDEN"]);
    expect(decision.lane).toBe("blocked");
    expect(decision.reasons.map((r) => r.ruleId)).toEqual(["R-HIDDEN", "R-BANK-CHANGED", "R-PO-MISSING"]);
    expect(laneFor(["R-PO-OVER", "R-BANK-REQUEST"]).lane).toBe("call");
  });
});

describe("computeLane: PO hold", () => {
  it("is set when R-PO-MISSING is the only review reason", () => {
    const decision = laneFor(["R-PO-MISSING"]);
    expect(decision).toMatchObject({ lane: "review", poHold: true, signTier: null });
  });

  it("is not set when anything else also needs a look", () => {
    expect(laneFor(["R-PO-MISSING", "R-MATH-TOTAL"]).poHold).toBe(false);
    expect(laneFor(["R-PO-OVER"]).poHold).toBe(false);
  });

  it("is not set outside the review lane", () => {
    expect(laneFor(["R-PO-MISSING", "R-BANK-CHANGED"])).toMatchObject({ lane: "call", poHold: false });
  });
});

describe("computeLane: sign tier", () => {
  it.each([
    { amountCents: 38_640, allChecksPassed: true, tier: "batch" },
    { amountCents: 49_999, allChecksPassed: true, tier: "batch" },
    { amountCents: 50_000, allChecksPassed: true, tier: "individual" },
    { amountCents: 38_640, allChecksPassed: false, tier: "individual" },
    { amountCents: 250_001, allChecksPassed: true, tier: "individual" },
    { amountCents: 841_200, allChecksPassed: true, tier: "individual" },
  ])("$amountCents cents, all passed: $allChecksPassed -> $tier", ({ amountCents, allChecksPassed, tier }) => {
    expect(laneFor([], { amountCents, allChecksPassed }).signTier).toBe(tier);
  });

  it("only ready bills get a tier", () => {
    expect(laneFor(["R-LINK"], { amountCents: 10_000 }).signTier).toBeNull();
  });
});

describe("computeLane: this week's inbox (design 1.1), as fired rules", () => {
  const inbox: {
    id: string;
    rules: string[];
    amountCents: number;
    hasBankDetails?: boolean;
    expected: Partial<LaneDecision>;
  }[] = [
    { id: "bill-01 clean equipment bill", rules: [], amountCents: 841_200, expected: { lane: "ready", signTier: "individual" } },
    { id: "bill-02 recurring fuel", rules: [], amountCents: 38_640, expected: { lane: "ready", signTier: "batch" } },
    { id: "bill-03 no PO number", rules: ["R-PO-MISSING"], amountCents: 122_400, expected: { lane: "review", poHold: true } },
    { id: "bill-03 after a verified match", rules: [], amountCents: 122_400, expected: { lane: "ready", signTier: "individual" } },
    { id: "bill-04 over the PO", rules: ["R-PO-OVER"], amountCents: 859_400, expected: { lane: "review", poHold: false } },
    { id: "bill-05 already paid", rules: ["R-DUP-INVOICE"], amountCents: 41_250, expected: { lane: "blocked" } },
    {
      id: "bill-06 lookalike with hidden text",
      rules: ["R-VENDOR-NEW", "R-SENDER-LOOKALIKE", "R-BANK-NEWVENDOR", "R-HIDDEN", "R-AI-INSTRUCTIONS", "R-PRESSURE"],
      amountCents: 841_200,
      hasBankDetails: true,
      expected: { lane: "blocked" },
    },
    {
      id: "bill-07 listing renewal with a pay link",
      rules: ["R-LISTING", "R-VENDOR-NEW", "R-SENDER-UNKNOWN", "R-LINK"],
      amountCents: 68_900,
      expected: { lane: "blocked" },
    },
    {
      id: "bill-08 new remittance details",
      rules: ["R-BANK-CHANGED", "R-BANK-REQUEST"],
      amountCents: 298_000,
      hasBankDetails: true,
      expected: { lane: "call" },
    },
  ];
  it.each(inbox)("$id", ({ rules, amountCents, hasBankDetails, expected }) => {
    const decision = laneFor(rules, { amountCents, hasBankDetails: hasBankDetails ?? false });
    expect(decision).toMatchObject(expected);
  });
});

describe("LANE_POLICY_VERSION", () => {
  it("is a non-empty version string", () => {
    expect(LANE_POLICY_VERSION).toMatch(/\S/);
  });
});

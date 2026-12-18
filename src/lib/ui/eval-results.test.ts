import { describe, expect, it } from "vitest";
import { formatEvalCell, humanizeEvalKey, summarizeEvalResults } from "./eval-results";

describe("summarizeEvalResults", () => {
  it("turns scalars into facts and object maps / arrays into tables", () => {
    const summary = summarizeEvalResults({
      generatedAt: "2026-12-14T10:00:00Z",
      mode: "offline",
      ablations: {
        both: { accuracy: 1, falseHolds: 0, costUsd: 0.12 },
        "checks-only": { accuracy: 0.9, falseHolds: 8 },
      },
      bills: [{ id: "e-01", expected: "ready", actual: "ready", nested: { skip: true } }],
      ignored: [1, 2, 3],
    });
    expect(summary.facts).toEqual([
      { label: "Generated at", value: "2026-12-14T10:00:00Z" },
      { label: "Mode", value: "offline" },
    ]);
    expect(summary.tables).toHaveLength(2);
    expect(summary.tables[0]).toEqual({
      title: "Ablations",
      columns: ["accuracy", "falseHolds", "costUsd"],
      rows: [
        { label: "both", cells: [1, 0, 0.12] },
        { label: "checks-only", cells: [0.9, 8, null] },
      ],
    });
    expect(summary.tables[1].columns).toEqual(["id", "expected", "actual"]);
  });

  it("returns nothing for non-objects", () => {
    expect(summarizeEvalResults([1, 2])).toEqual({ facts: [], tables: [] });
    expect(summarizeEvalResults(null)).toEqual({ facts: [], tables: [] });
  });
});

describe("formatting", () => {
  it("humanizes keys", () => {
    expect(humanizeEvalKey("falseHolds")).toBe("False holds");
    expect(humanizeEvalKey("lane_accuracy")).toBe("Lane accuracy");
  });
  it("formats rates, costs and counts", () => {
    expect(formatEvalCell(0.975, "accuracy")).toBe("97.5%");
    expect(formatEvalCell(0.0042, "costUsd")).toBe("$0.0042");
    expect(formatEvalCell(1200, "bills")).toBe("1,200");
    expect(formatEvalCell(null, "x")).toBe("–");
    expect(formatEvalCell(true, "x")).toBe("yes");
  });
});

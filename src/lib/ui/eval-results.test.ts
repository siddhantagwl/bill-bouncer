import { readFileSync } from "node:fs";
import path from "node:path";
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
    expect(summarizeEvalResults([1, 2])).toEqual({ facts: [], tables: [], notes: [] });
    expect(summarizeEvalResults(null)).toEqual({ facts: [], tables: [], notes: [] });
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

describe("summarizeEvalResults with the documented results format (schemaVersion 1)", () => {
  const offlineResults = JSON.parse(readFileSync(path.join(process.cwd(), "evals/results/offline.json"), "utf8")) as unknown;

  it("leads with the ablation comparison, one plain-English row per ablation", () => {
    const summary = summarizeEvalResults(offlineResults);
    const comparison = summary.tables[0];
    expect(comparison.title).toMatch(/Which layers decide/);
    expect(comparison.rows.map((row) => row.label)).toEqual(["Rules + AI agent (production)", "Rules only", "AI only"]);
    const production = comparison.rows[0].cells;
    expect(production[comparison.columns.indexOf("Unsafe payment drafts")]).toBe(0);
    expect(production[comparison.columns.indexOf("Scams caught")]).toBe("100.0%");
    expect(String(production[comparison.columns.indexOf("Real bills wrongly held")])).toMatch(/^0 of \d+$/);
  });

  it("explains that offline numbers measure the rules, not the model", () => {
    const summary = summarizeEvalResults(offlineResults);
    expect(summary.notes.join(" ")).toMatch(/not how well a model reads bills/);
    expect(summary.facts.find((fact) => fact.label === "Mode")?.value).toBe("offline");
  });

  it("adds a by-kind table with readable kind and lane names", () => {
    const summary = summarizeEvalResults(offlineResults);
    const byKind = summary.tables.find((table) => table.title.startsWith("By kind"));
    expect(byKind?.rows.map((row) => row.label)).toContain("Lookalike sender");
    const lookalike = byKind?.rows.find((row) => row.label === "Lookalike sender");
    expect(lookalike?.cells[1]).toBe("Don't pay");
  });
});

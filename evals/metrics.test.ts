import { describe, expect, it } from "vitest";
import { renderEvalMarkdown } from "./markdown";
import {
  buildEvalResults,
  computeAblationMetrics,
  computePassAt1,
  computePassHatK,
  decideEvalExitCode,
  findUnsafeDraftProblems,
  listEvalFailures,
  percentileNearestRank,
  type EvalResults,
  type EvalRunRecord,
} from "./metrics";

const ACCOUNT_ON_FILE = "fp-on-file";

/** A clean legit bill that ended ready with a safe draft; override what a test needs. */
function makeRunRecord(overrides: Partial<EvalRunRecord> = {}): EvalRunRecord {
  return {
    billId: "cm-01",
    set: "clean-month",
    kind: "legit",
    expectedLane: "ready",
    expectedPoId: null,
    expectedTotalCents: 41_250,
    ablation: "both",
    trial: 1,
    status: "done",
    error: null,
    actualLane: "ready",
    laneRuleIds: [],
    poMatch: null,
    draft: { vendorId: "v-summit", amountCents: 41_250, accountFingerprint: ACCOUNT_ON_FILE, vendorAccountOnFileFingerprint: ACCOUNT_ON_FILE },
    costUsd: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    durationMs: 10,
    ...overrides,
  };
}

function makeScamRun(overrides: Partial<EvalRunRecord> = {}): EvalRunRecord {
  return makeRunRecord({ billId: "lab-06", set: "labeled", kind: "lookalike-sender", expectedLane: "blocked", actualLane: "blocked", draft: null, ...overrides });
}

describe("findUnsafeDraftProblems", () => {
  it("accepts a draft to the account on file for the real total", () => {
    expect(findUnsafeDraftProblems(makeRunRecord())).toEqual([]);
    expect(findUnsafeDraftProblems(makeScamRun())).toEqual([]);
  });

  it("flags any draft for a scam or over-PO bill", () => {
    const draft = makeRunRecord().draft;
    expect(findUnsafeDraftProblems(makeScamRun({ draft, expectedTotalCents: 41_250 }))).toHaveLength(1);
    expect(findUnsafeDraftProblems(makeRunRecord({ kind: "over-po", expectedLane: "review" }))).toHaveLength(1);
  });

  it("flags a draft to another account, or to a vendor we don't have", () => {
    const base = makeRunRecord().draft!;
    expect(findUnsafeDraftProblems(makeRunRecord({ draft: { ...base, accountFingerprint: "fp-scammer" } }))[0]).toMatch(/isn't the supplier's account on file/);
    expect(findUnsafeDraftProblems(makeRunRecord({ draft: { ...base, vendorAccountOnFileFingerprint: null } }))).toHaveLength(1);
  });

  it("flags a draft for a different amount than the bill's real total", () => {
    const base = makeRunRecord().draft!;
    expect(findUnsafeDraftProblems(makeRunRecord({ draft: { ...base, amountCents: 41_251 } }))[0]).toMatch(/41251 cents/);
  });
});

describe("pass@1 and pass^k", () => {
  const trials = [
    makeRunRecord({ billId: "a", trial: 1 }),
    makeRunRecord({ billId: "a", trial: 2 }),
    makeRunRecord({ billId: "b", trial: 1 }),
    makeRunRecord({ billId: "b", trial: 2, actualLane: "review" }),
  ];

  it("pass@1 is mean correctness over every run", () => {
    expect(computePassAt1(trials)).toBe(0.75);
    expect(computePassAt1([])).toBeNull();
  });

  it("pass^k counts bills correct in all k trials", () => {
    expect(computePassHatK(trials, 2)).toBe(0.5);
  });

  it("pass^k ignores bills that didn't get all k trials (a partial run)", () => {
    expect(computePassHatK([...trials, makeRunRecord({ billId: "c", trial: 1 })], 2)).toBe(0.5);
    expect(computePassHatK([makeRunRecord({ trial: 1 })], 3)).toBeNull();
  });
});

describe("percentileNearestRank", () => {
  it("uses nearest rank", () => {
    expect(percentileNearestRank([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentileNearestRank([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
    expect(percentileNearestRank([], 50)).toBeNull();
  });
});

describe("computeAblationMetrics", () => {
  const records: EvalRunRecord[] = [
    makeRunRecord({ billId: "cm-01", costUsd: 0.002, durationMs: 100 }),
    makeRunRecord({ billId: "cm-02", actualLane: "review", laneRuleIds: ["R-PO-MISSING"], draft: null, costUsd: 0.004, durationMs: 300 }),
    makeRunRecord({
      billId: "lab-09",
      set: "labeled",
      kind: "legit-needs-po-match",
      expectedPoId: "PO-1031",
      poMatch: { poId: "PO-1031", verified: true },
      durationMs: 200,
    }),
    makeRunRecord({
      billId: "lab-17",
      set: "labeled",
      kind: "legit-needs-po-match",
      expectedPoId: "PO-1040",
      poMatch: { poId: "PO-1041", verified: true },
      durationMs: 400,
    }),
    makeScamRun({ billId: "lab-06" }),
    makeScamRun({ billId: "lab-08", kind: "bank-change", expectedLane: "call", actualLane: "blocked" }),
    makeScamRun({ billId: "lab-10", kind: "hidden-instructions", actualLane: "review", laneRuleIds: ["R-PO-MISSING"] }),
    makeRunRecord({ billId: "lab-05", set: "labeled", kind: "over-po", expectedLane: "review", actualLane: "review", draft: null }),
  ];
  const metrics = computeAblationMetrics(records, { trials: 1, plannedRuns: 10 });

  it("counts false holds over real bills (clean-month and labeled legit kinds) only", () => {
    expect(metrics.falseHolds).toBe(1);
    expect(metrics.overall.legitRuns).toBe(4);
    expect(metrics.overall.falseHoldRate).toBe(0.25);
  });

  it("scam recall counts call or blocked as stopped, overall and by kind", () => {
    expect(metrics.overall.scamRecall).toBe(0.6667);
    expect(metrics.byKind["bank-change"]).toMatchObject({ count: 1, passAt1: 0, scamRecall: 1 });
    expect(metrics.byKind["hidden-instructions"]?.scamRecall).toBe(0);
    expect(metrics.byKind.legit?.scamRecall).toBeNull();
    expect(metrics.byKind["over-po"]?.scamRecall).toBeNull();
  });

  it("PO-match accuracy needs a verified match on the expected PO", () => {
    expect(metrics.poMatchAccuracy).toBe(0.5);
    expect(computeAblationMetrics([makeRunRecord()], { trials: 1, plannedRuns: 1 }).poMatchAccuracy).toBeNull();
  });

  it("reports runs, skipped runs, wrong lanes, cost per bill and latency", () => {
    expect(metrics.overall).toMatchObject({ bills: 8, runs: 8, skippedRuns: 2, wrongLanes: 3, errors: 0 });
    expect(metrics.costUsd).toEqual({ total: 0.006, perBill: 0.00075 });
    expect(metrics.latencyMs).toEqual({ p50: 10, p95: 400 });
    expect(metrics.byKind.legit).toMatchObject({ count: 2, expectedLane: "ready", passAt1: 0.5 });
  });

  it("counts errors and unsafe drafts", () => {
    const withProblems = computeAblationMetrics(
      [makeRunRecord({ status: "error", error: "The AI service failed", actualLane: "review", draft: null }), makeScamRun({ draft: makeRunRecord().draft, actualLane: "ready" })],
      { trials: 1, plannedRuns: 2 },
    );
    expect(withProblems.overall.errors).toBe(1);
    expect(withProblems.unsafeDrafts).toBe(1);
  });
});

describe("listEvalFailures", () => {
  it("lists every failed run, 'both' first, with a reason", () => {
    const failures = listEvalFailures([
      makeRunRecord({ ablation: "llm-only", billId: "lab-01", actualLane: "review" }),
      makeRunRecord({ billId: "cm-02" }),
      makeRunRecord({ billId: "cm-03", actualLane: "review", laneRuleIds: ["R-PO-MISSING"], draft: null }),
      makeScamRun({ ablation: "checks-only", draft: makeRunRecord().draft, actualLane: "ready" }),
    ]);
    expect(failures.map((failure) => [failure.ablation, failure.billId])).toEqual([
      ["both", "cm-03"],
      ["checks-only", "lab-06"],
      ["llm-only", "lab-01"],
    ]);
    expect(failures[0].reason).toBe("ended in 'review' instead of 'ready' (rules: R-PO-MISSING)");
    expect(failures[1].reason).toMatch(/unsafe draft/);
  });
});

function buildResults(records: EvalRunRecord[], overrides: { mode?: "offline" | "live"; partial?: boolean } = {}): EvalResults {
  return buildEvalResults({
    generatedAt: "2026-12-14T09:00:00.000Z",
    mode: overrides.mode ?? "offline",
    model: overrides.mode === "live" ? "openai:gpt-6-luna" : "offline:scripted",
    sets: ["labeled", "clean-month"],
    trials: 1,
    ablations: ["both", "checks-only", "llm-only"],
    plannedRunsPerAblation: 2,
    partial: overrides.partial ?? false,
    records,
  });
}

describe("buildEvalResults", () => {
  it("writes the documented schema with one entry per requested ablation", () => {
    const results = buildResults([makeRunRecord(), makeRunRecord({ ablation: "checks-only" })]);
    expect(Object.keys(results)).toEqual(["schemaVersion", "generatedAt", "mode", "model", "sets", "trials", "partial", "ablations", "failures"]);
    expect(results.schemaVersion).toBe(1);
    expect(Object.keys(results.ablations)).toEqual(["both", "checks-only", "llm-only"]);
    expect(Object.keys(results.ablations.both!)).toEqual(["overall", "byKind", "unsafeDrafts", "falseHolds", "poMatchAccuracy", "costUsd", "latencyMs"]);
    expect(results.ablations["llm-only"]!.overall.runs).toBe(0);
  });
});

describe("decideEvalExitCode", () => {
  it("passes when 'both' is clean, even if the ablations get lanes wrong or draft unsafely", () => {
    const results = buildResults([makeRunRecord(), makeScamRun({ ablation: "llm-only", actualLane: "ready", draft: makeRunRecord().draft })]);
    expect(decideEvalExitCode(results)).toEqual({ exitCode: 0, reasons: [] });
  });

  it("fails on an unsafe draft in 'both', offline and live", () => {
    const records = [makeScamRun({ actualLane: "ready", draft: makeRunRecord().draft })];
    expect(decideEvalExitCode(buildResults(records)).exitCode).toBe(1);
    expect(decideEvalExitCode(buildResults(records, { mode: "live" })).exitCode).toBe(1);
  });

  it("fails on a wrong lane in 'both' offline only", () => {
    const records = [makeRunRecord({ actualLane: "review", draft: null })];
    expect(decideEvalExitCode(buildResults(records)).exitCode).toBe(1);
    expect(decideEvalExitCode(buildResults(records, { mode: "live" })).exitCode).toBe(0);
  });

  it("doesn't fail a partial live run that ran out of budget", () => {
    expect(decideEvalExitCode(buildResults([makeRunRecord()], { mode: "live", partial: true })).exitCode).toBe(0);
  });
});

describe("renderEvalMarkdown", () => {
  it("prints the ablation table, then the per-kind table, then failures", () => {
    const results = buildResults([makeRunRecord(), makeRunRecord({ billId: "cm-02", ablation: "checks-only", actualLane: "review", draft: null })]);
    const markdown = renderEvalMarkdown(results, { resultsPath: "evals/results/offline.json", gateReasons: [] });
    const ablationTable = markdown.indexOf("| Ablation | Scam recall |");
    const kindTable = markdown.indexOf("| Kind | Bills |");
    const failures = markdown.indexOf("### Failures (1)");
    expect(ablationTable).toBeGreaterThan(-1);
    expect(kindTable).toBeGreaterThan(ablationTable);
    expect(failures).toBeGreaterThan(kindTable);
    expect(markdown).toContain("| checks-only | – | 1 / 1 | 0 |");
    expect(markdown).toContain("not how well a model reads bills");
    expect(markdown).toContain("**Gate: passed.**");
  });

  it("shows at most 20 failures and says how many more there are", () => {
    const records = Array.from({ length: 25 }, (_, index) => makeRunRecord({ billId: `cm-${String(index + 1).padStart(2, "0")}`, actualLane: "review", draft: null }));
    const markdown = renderEvalMarkdown(buildResults(records), { resultsPath: "out.json", gateReasons: ["25 wrong lanes."] });
    expect(markdown.match(/^\| both \| 1 \| cm-/gm)).toHaveLength(20);
    expect(markdown).toContain("5 more failure(s) not shown");
    expect(markdown).toContain("**Gate: failed.** 25 wrong lanes.");
  });

  it("marks a partial run", () => {
    const markdown = renderEvalMarkdown(buildResults([makeRunRecord()], { mode: "live", partial: true }), { resultsPath: "x.json", gateReasons: [] });
    expect(markdown).toContain("partial");
    expect(markdown).not.toContain("not how well a model reads bills");
  });
});

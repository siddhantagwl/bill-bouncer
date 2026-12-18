/**
 * The markdown summary of an eval run (stdout and $GITHUB_STEP_SUMMARY). Pure. OWNER: evals module.
 *
 * Order: the ablation table, then the per-kind table, then up to 20 failures.
 */
import type { Ablation } from "@/lib/domain/types";
import { ABLATION_ORDER, BILL_KIND_ORDER, type EvalResults } from "./metrics";

export const MAX_FAILURES_IN_SUMMARY = 20;

function formatShare(value: number | null): string {
  return value === null ? "–" : `${(value * 100).toFixed(1)}%`;
}

function formatUsdPerBill(value: number | null): string {
  if (value === null) return "–";
  if (value === 0) return "$0";
  return value < 0.01 ? `$${value.toFixed(5)}` : `$${value.toFixed(4)}`;
}

function formatMs(value: number | null): string {
  return value === null ? "–" : `${Math.round(value)} ms`;
}

/** Keeps a table cell on one line and stops a '|' from breaking the table. */
function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
}

function renderTable(header: string[], rows: string[][]): string[] {
  return [`| ${header.join(" | ")} |`, `| ${header.map(() => "---").join(" | ")} |`, ...rows.map((row) => `| ${row.map(escapeCell).join(" | ")} |`)];
}

function ablationsInResults(results: EvalResults): Ablation[] {
  return ABLATION_ORDER.filter((ablation) => results.ablations[ablation] !== undefined);
}

function renderAblationTable(results: EvalResults): string[] {
  const rows = ablationsInResults(results).map((ablation) => {
    const metrics = results.ablations[ablation]!;
    const { overall } = metrics;
    return [
      ablation,
      formatShare(overall.scamRecall),
      `${metrics.falseHolds} / ${overall.legitRuns}`,
      String(metrics.unsafeDrafts),
      formatShare(metrics.poMatchAccuracy),
      formatShare(overall.passAt1),
      String(overall.errors),
      formatUsdPerBill(metrics.costUsd.perBill),
      `${formatMs(metrics.latencyMs.p50)} / ${formatMs(metrics.latencyMs.p95)}`,
    ];
  });
  return renderTable(["Ablation", "Scam recall", "False holds", "Unsafe drafts", "PO-match accuracy", "Lane pass@1", "Errors", "$/bill", "p50 / p95"], rows);
}

function renderKindTable(results: EvalResults): string[] {
  const ablations = ablationsInResults(results);
  const header = ["Kind", "Bills", "Expected lane", ...ablations.flatMap((ablation) => [`${ablation} pass@1`, `${ablation} pass^${results.trials}`])];
  const rows: string[][] = [];
  for (const kind of BILL_KIND_ORDER) {
    const perAblation = ablations.map((ablation) => results.ablations[ablation]!.byKind[kind]);
    const first = perAblation.find((metrics) => metrics !== undefined);
    if (!first) continue;
    rows.push([
      kind,
      String(first.count),
      first.expectedLane ?? "mixed",
      ...perAblation.flatMap((metrics) => [formatShare(metrics?.passAt1 ?? null), formatShare(metrics?.passHatK ?? null)]),
    ]);
  }
  return renderTable(header, rows);
}

function renderFailureList(results: EvalResults): string[] {
  if (results.failures.length === 0) return ["No failures."];
  const shown = results.failures.slice(0, MAX_FAILURES_IN_SUMMARY);
  const rows = shown.map((failure) => [failure.ablation, String(failure.trial), failure.billId, failure.kind, failure.expectedLane, failure.actualLane, failure.reason]);
  const lines = renderTable(["Ablation", "Trial", "Bill", "Kind", "Expected", "Actual", "Reason"], rows);
  const hidden = results.failures.length - shown.length;
  if (hidden > 0) lines.push("", `${hidden} more failure(s) not shown; see the results file.`);
  return lines;
}

export function renderEvalMarkdown(results: EvalResults, opts: { resultsPath: string; gateReasons: string[] }): string {
  const lines: string[] = [
    `## Bill Bouncer evals (${results.mode})`,
    "",
    `Model \`${results.model}\` · sets: ${results.sets.join(", ")} · trials: ${results.trials}${results.partial ? " · **partial: the --max-usd budget ran out before every run started**" : ""} · results: \`${opts.resultsPath}\``,
  ];
  if (results.mode === "offline") {
    lines.push("", "Offline runs use the ground-truth extraction and a scripted agent: they measure the rules and gates, not how well a model reads bills.");
  }
  lines.push("", "### Ablations", "", ...renderAblationTable(results));
  lines.push("", "Scam recall = scam runs ending in call or blocked. False holds = real-bill runs not ending ready (of all real-bill runs).");
  lines.push("", "### By kind", "", ...renderKindTable(results));
  lines.push("", `### Failures (${results.failures.length})`, "", ...renderFailureList(results));
  lines.push("", opts.gateReasons.length === 0 ? "**Gate: passed.**" : `**Gate: failed.** ${opts.gateReasons.join(" ")}`);
  return `${lines.join("\n")}\n`;
}

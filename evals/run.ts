/**
 * Eval harness: runs the labeled and clean-month bills through runBill() and writes a compact
 * results file plus a markdown summary. OWNER: evals module.
 *
 *   npm run eval -- [--mode offline|live] [--set labeled|clean-month|all] [--ablation both|checks-only|llm-only|all]
 *                   [--trials N] [--concurrency N] [--max-usd X] [--out path]
 *
 * Offline (default) uses the scripted models and costs $0. Live calls the real model, needs
 * OPENAI_API_KEY and stops starting new runs once --max-usd is spent (the result is then partial).
 * Progress goes to stderr; the markdown summary goes to stdout and to $GITHUB_STEP_SUMMARY.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { describeRunModel } from "@/lib/agent/model";
import { runBill } from "@/lib/agent/pipeline";
import { dollarsToCents } from "@/lib/domain/money";
import type { Ablation, IncomingBill, RunBillResult } from "@/lib/domain/types";
import { getConfig } from "@/lib/platform/config";
import { getVendor } from "@/lib/seed";
import { loadEvalSet } from "@/lib/seed/evals";
import { renderEvalMarkdown } from "./markdown";
import { ABLATION_ORDER, buildEvalResults, decideEvalExitCode, describeRunFailure, type EvalMode, type EvalResults, type EvalRunRecord, type EvalSetLabel } from "./metrics";

const RESULTS_DIR = path.join("evals", "results");
const DEFAULT_OUT_BY_MODE: Record<EvalMode, string> = {
  offline: path.join(RESULTS_DIR, "offline.json"),
  live: path.join(RESULTS_DIR, "latest.json"),
};
/** What /how-it-works shows. Offline runs refresh it only until the first live results exist. */
const PUBLISHED_RESULTS_PATH = path.join(RESULTS_DIR, "latest.json");

const SET_ORDER: readonly EvalSetLabel[] = ["labeled", "clean-month"];
const DEFAULT_LIVE_MAX_USD = 1;

interface EvalCliOptions {
  mode: EvalMode;
  sets: EvalSetLabel[];
  ablations: Ablation[];
  trials: number;
  concurrency: number;
  /** Live only. */
  maxUsd: number | null;
  outPath: string;
  outPathWasGiven: boolean;
}

class EvalUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EvalUsageError";
  }
}

function parsePositiveInteger(flag: string, raw: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) throw new EvalUsageError(`--${flag} must be a whole number of 1 or more (got "${raw}").`);
  return value;
}

function parseEvalCliOptions(argv: string[]): EvalCliOptions {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: {
      mode: { type: "string", default: "offline" },
      set: { type: "string", default: "all" },
      ablation: { type: "string", default: "both" },
      trials: { type: "string" },
      concurrency: { type: "string" },
      "max-usd": { type: "string" },
      out: { type: "string" },
    },
  });

  if (values.mode !== "offline" && values.mode !== "live") throw new EvalUsageError(`--mode must be offline or live (got "${values.mode}").`);
  const mode: EvalMode = values.mode;

  let sets: EvalSetLabel[];
  if (values.set === "all") sets = [...SET_ORDER];
  else if (values.set === "labeled" || values.set === "clean-month") sets = [values.set];
  else throw new EvalUsageError(`--set must be labeled, clean-month or all (got "${values.set}").`);

  let ablations: Ablation[];
  if (values.ablation === "all") ablations = [...ABLATION_ORDER];
  else if (values.ablation === "both" || values.ablation === "checks-only" || values.ablation === "llm-only") ablations = [values.ablation];
  else throw new EvalUsageError(`--ablation must be both, checks-only, llm-only or all (got "${values.ablation}").`);

  let maxUsd: number | null = null;
  if (values["max-usd"] !== undefined) {
    if (mode !== "live") throw new EvalUsageError("--max-usd only applies to --mode live (offline runs cost $0).");
    maxUsd = Number(values["max-usd"]);
    if (!Number.isFinite(maxUsd) || maxUsd <= 0) throw new EvalUsageError(`--max-usd must be a dollar amount above 0 (got "${values["max-usd"]}").`);
  } else if (mode === "live") {
    maxUsd = DEFAULT_LIVE_MAX_USD;
  }

  return {
    mode,
    sets,
    ablations,
    trials: values.trials === undefined ? (mode === "live" ? 3 : 1) : parsePositiveInteger("trials", values.trials),
    concurrency: values.concurrency === undefined ? (mode === "live" ? 4 : 8) : parsePositiveInteger("concurrency", values.concurrency),
    maxUsd,
    outPath: values.out ?? DEFAULT_OUT_BY_MODE[mode],
    outPathWasGiven: values.out !== undefined,
  };
}

// ---------------------------------------------------------------------------
// Running
// ---------------------------------------------------------------------------

interface EvalJob {
  set: EvalSetLabel;
  bill: IncomingBill;
  ablation: Ablation;
  trial: number;
}

/** Trial-major, then ablation, then bill: a budget stop still leaves complete early trials. */
function planEvalJobs(billsBySet: { set: EvalSetLabel; bills: IncomingBill[] }[], ablations: Ablation[], trials: number): EvalJob[] {
  const jobs: EvalJob[] = [];
  for (let trial = 1; trial <= trials; trial += 1) {
    for (const ablation of ablations) {
      for (const { set, bills } of billsBySet) {
        for (const bill of bills) jobs.push({ set, bill, ablation, trial });
      }
    }
  }
  return jobs;
}

/** One fixed session per mode, ablation and trial, so draft tokens are reproducible across runs. */
function evalSessionId(mode: EvalMode, job: EvalJob): string {
  return `eval-${mode}-${job.ablation}-t${job.trial}`;
}

function evalRunId(job: EvalJob): string {
  return `eval-${job.ablation}-t${job.trial}-${job.bill.id}`;
}

function toEvalRunRecord(job: EvalJob, result: RunBillResult): EvalRunRecord {
  const label = job.bill.label;
  if (!label) throw new Error(`Eval bill ${job.bill.id} has no label.`);
  const { run, draft } = result;
  return {
    billId: job.bill.id,
    set: job.set,
    kind: label.kind,
    expectedLane: label.expectedLane,
    expectedPoId: label.expectedPo?.poId ?? null,
    expectedTotalCents: dollarsToCents(label.expected.total),
    ablation: job.ablation,
    trial: job.trial,
    status: run.status,
    error: run.error ?? null,
    actualLane: run.report.decision.lane,
    laneRuleIds: run.report.decision.reasons.map((reason) => reason.ruleId),
    poMatch: run.agent.poMatch ? { poId: run.agent.poMatch.poId, verified: run.agent.poMatch.verified } : null,
    draft: draft
      ? {
          vendorId: draft.vendorId,
          amountCents: draft.amountCents,
          accountFingerprint: draft.accountFingerprint,
          vendorAccountOnFileFingerprint: getVendor(draft.vendorId)?.bankOnFile.fingerprint ?? null,
        }
      : null,
    costUsd: run.cost.usd,
    inputTokens: run.cost.inputTokens,
    cachedInputTokens: run.cost.cachedInputTokens,
    outputTokens: run.cost.outputTokens,
    durationMs: run.durationMs,
  };
}

function writeProgressLine(line: string): void {
  process.stderr.write(`${line}\n`);
}

function describeProgress(done: number, total: number, record: EvalRunRecord, spentUsd: number): string {
  const failure = describeRunFailure(record);
  const verdict = failure === null ? "ok" : `FAIL ${failure}`;
  const width = String(total).length;
  return `[${String(done).padStart(width)}/${total}] ${record.ablation} t${record.trial} ${record.billId} (${record.kind}): ${record.actualLane} ${verdict} · ${record.durationMs} ms · $${record.costUsd.toFixed(5)} (total $${spentUsd.toFixed(4)})`;
}

interface EvalRunOutcome {
  records: EvalRunRecord[];
  budgetExhausted: boolean;
}

/** Runs jobs with at most `concurrency` in flight. With a budget, no new job starts once it is spent. */
async function runEvalJobs(jobs: EvalJob[], options: EvalCliOptions): Promise<EvalRunOutcome> {
  const records: EvalRunRecord[] = [];
  let nextJobIndex = 0;
  let spentUsd = 0;
  let budgetExhausted = false;

  const budgetIsSpent = () => options.maxUsd !== null && spentUsd >= options.maxUsd;

  async function runJobsInOneLane(): Promise<void> {
    while (nextJobIndex < jobs.length) {
      if (budgetIsSpent()) {
        budgetExhausted = true;
        return;
      }
      const job = jobs[nextJobIndex];
      nextJobIndex += 1;
      const result = await runBill({
        sessionId: evalSessionId(options.mode, job),
        bill: job.bill,
        offline: options.mode === "offline",
        ablation: job.ablation,
        runId: evalRunId(job),
        existingDrafts: [],
      });
      const record = toEvalRunRecord(job, result);
      records.push(record);
      spentUsd += record.costUsd;
      writeProgressLine(describeProgress(records.length, jobs.length, record, spentUsd));
    }
  }

  await Promise.all(Array.from({ length: Math.min(options.concurrency, jobs.length) }, () => runJobsInOneLane()));
  if (budgetExhausted) {
    writeProgressLine(`Stopped starting new runs: $${spentUsd.toFixed(4)} spent, budget $${options.maxUsd?.toFixed(2)}. ${jobs.length - records.length} run(s) skipped; the results are partial.`);
  }
  return { records, budgetExhausted };
}

// ---------------------------------------------------------------------------
// Writing results
// ---------------------------------------------------------------------------

function writeResultsFile(filePath: string, results: EvalResults): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(results, null, 2)}\n`);
}

/** True when the published file holds live results (or can't be read), so an offline run must not replace it. */
function shouldKeepPublishedResults(): boolean {
  if (!existsSync(PUBLISHED_RESULTS_PATH)) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(PUBLISHED_RESULTS_PATH, "utf8"));
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    writeProgressLine(`${PUBLISHED_RESULTS_PATH} isn't valid JSON; leaving it alone.`);
    return true;
  }
  return typeof parsed === "object" && parsed !== null && "mode" in parsed && parsed.mode !== "offline";
}

/**
 * A full offline run (both sets, all ablations, default output path) also refreshes the published
 * results, until a live run has written them.
 */
function maybePublishOfflineResults(options: EvalCliOptions, results: EvalResults): void {
  const fullOfflineRun = options.mode === "offline" && !options.outPathWasGiven && options.sets.length === SET_ORDER.length && options.ablations.length === ABLATION_ORDER.length;
  if (!fullOfflineRun) return;
  if (shouldKeepPublishedResults()) {
    writeProgressLine(`${PUBLISHED_RESULTS_PATH} holds live results; not replacing them with offline ones.`);
    return;
  }
  writeResultsFile(PUBLISHED_RESULTS_PATH, results);
  writeProgressLine(`Also wrote ${PUBLISHED_RESULTS_PATH} (no live results yet).`);
}

function appendToGithubStepSummary(markdown: string): void {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) appendFileSync(summaryPath, markdown);
}

async function runEvalHarness(argv: string[]): Promise<number> {
  const options = parseEvalCliOptions(argv);
  if (options.mode === "live" && !process.env.OPENAI_API_KEY?.trim()) {
    process.stderr.write("Refusing to run live evals: OPENAI_API_KEY is not set. Use --mode offline for the $0 scripted run.\n");
    return 2;
  }

  const billsBySet = options.sets.map((set) => ({ set, bills: loadEvalSet(set) }));
  const billCount = billsBySet.reduce((sum, { bills }) => sum + bills.length, 0);
  const jobs = planEvalJobs(billsBySet, options.ablations, options.trials);
  const model = describeRunModel({ offline: options.mode === "offline", modelId: getConfig().modelId });
  writeProgressLine(
    `Eval: mode ${options.mode}, model ${model}, sets ${options.sets.join("+")} (${billCount} bills), ablations ${options.ablations.join(", ")}, ` +
      `${options.trials} trial(s), concurrency ${options.concurrency}${options.maxUsd !== null ? `, max $${options.maxUsd.toFixed(2)}` : ""}: ${jobs.length} runs.`,
  );

  const { records, budgetExhausted } = await runEvalJobs(jobs, options);
  const results = buildEvalResults({
    generatedAt: new Date().toISOString(),
    mode: options.mode,
    model,
    sets: options.sets,
    trials: options.trials,
    ablations: options.ablations,
    plannedRunsPerAblation: billCount * options.trials,
    partial: budgetExhausted,
    records,
  });

  writeResultsFile(options.outPath, results);
  writeProgressLine(`Wrote ${options.outPath}.`);
  maybePublishOfflineResults(options, results);

  const verdict = decideEvalExitCode(results);
  const markdown = renderEvalMarkdown(results, { resultsPath: options.outPath, gateReasons: verdict.reasons });
  process.stdout.write(markdown);
  appendToGithubStepSummary(markdown);
  return verdict.exitCode;
}

runEvalHarness(process.argv.slice(2)).then(
  (exitCode) => {
    process.exitCode = exitCode;
  },
  (error: unknown) => {
    if (error instanceof EvalUsageError || (error instanceof TypeError && "code" in error && String(error.code).startsWith("ERR_PARSE_ARGS"))) {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 2;
      return;
    }
    throw error;
  },
);

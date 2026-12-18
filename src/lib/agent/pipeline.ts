/**
 * One bill, one short run: intake -> tool-less extractor -> check engine -> tool-using agent ->
 * re-check. OWNER: agent module.
 *
 * Model and API failures never throw out of runBill(): they give a status 'error' run in a safe
 * lane (at least 'review') with no draft. Programming errors still throw.
 */
import { randomUUID } from "node:crypto";
import { AISDKError, APICallError, type LanguageModel, type LanguageModelUsage } from "ai";
import { runChecks } from "@/lib/checks";
import { isMoreSevere, LANE_META } from "@/lib/domain/lanes";
import { formatCents } from "@/lib/domain/money";
import type {
  Ablation,
  AuditEvent,
  BillRun,
  CheckReport,
  ExtractedBill,
  IncomingBill,
  IntakeResult,
  PaymentDraft,
  RunBillResult,
  RunMode,
  ToolTraceEntry,
} from "@/lib/domain/types";
import { intakeBill } from "@/lib/intake";
import { getConfig } from "@/lib/platform/config";
import { getVendor } from "@/lib/seed";
import { GATED_PAYMENT_TOOL_NAMES, runBillAgent, writeFallbackSummary } from "./agent";
import { summarizeRunCost } from "./cost";
import { extractBill } from "./extractor";
import { runLlmOnlyAgent } from "./llm-only";
import { createLiveLanguageModel, describeRunModel } from "./model";
import { createOfflineAgentModel, createOfflineExtractorModel, createOfflineLlmOnlyAgentModel } from "./offline-model";
import { decidePaymentApproval } from "./policy";
import { createAgentRunState, raiseLaneDecision, recomputeRunReport, type AgentRunState } from "./run-state";
import { createPaymentDraft } from "./tools";

export interface RunBillOptions {
  sessionId: string;
  bill: IncomingBill;
  /** Scripted extractor + agent (MockLanguageModelV4), $0. Used when there is no model key, in tests, and in offline evals. */
  offline: boolean;
  /** Default 'both'. The others exist for the eval ablation. */
  ablation?: Ablation;
  /** Overrides for deterministic tests/evals. */
  runId?: string;
  now?: () => Date;
  /**
   * Every draft already in the session. The check engine reads them (another bill's payment for
   * the same invoice number blocks the bill; about the same amount, or an order already used up,
   * or one regular bill too many holds it in "Needs a look"), and so does the payment gate (one
   * payment per bill). Optional: without it, only this run's own draft counts.
   */
  existingDrafts?: PaymentDraft[];
}

interface RunContext {
  opts: RunBillOptions;
  ablation: Ablation;
  runId: string;
  now: () => Date;
  mode: RunMode;
  modelId: string;
  visitorBill: boolean;
}

/** What the model-and-check part of the run produced, before it is written up as a BillRun. */
interface RunAssembly {
  intake: IntakeResult;
  extracted: ExtractedBill | null;
  initialReport: CheckReport;
  finalReport: CheckReport;
  agent: BillRun["agent"];
  draft: PaymentDraft | null;
  withdrawnDraft: PaymentDraft | null;
  usages: LanguageModelUsage[];
  error: string | null;
}

function isVisitorBill(bill: IncomingBill): boolean {
  return bill.source === "custom-form" || bill.source === "custom-pdf";
}

function emptyAgentRecord(summary: string): BillRun["agent"] {
  return { summary, notes: [], trace: [], poMatch: null, vendorQuestion: null };
}

/**
 * What the run records about a model failure: a fixed plain-English sentence plus the error's
 * class and HTTP status, for "Under the hood". The provider's own message (which can carry account
 * details such as an organization id or rate-limit numbers) is logged on the server only; it never
 * reaches the run, the browser or the owner's activity log.
 */
function describeModelError(error: AISDKError, runId: string): string {
  console.error(`[bill-bouncer] model call failed in ${runId}`, error);
  const status = APICallError.isInstance(error) && error.statusCode !== undefined ? `, HTTP ${error.statusCode}` : "";
  return `The AI service didn't answer, so someone needs to look at this bill. (${error.name.replace(/^AI_/, "")}${status})`;
}

/** An error run is never ready: at least 'review', and never lower than the checks decided. */
function raiseReportForError(report: CheckReport): CheckReport {
  return {
    ...report,
    decision: raiseLaneDecision(report.decision, "review", "The assistant couldn't finish checking this bill, so someone needs to look at it."),
  };
}

function pickModels(ctx: RunContext, intake: IntakeResult): { extractor: LanguageModel; agent: LanguageModel; llmOnlyAgent: LanguageModel } {
  if (ctx.opts.offline) {
    return {
      extractor: createOfflineExtractorModel(ctx.opts.bill, intake),
      agent: createOfflineAgentModel(ctx.opts.bill),
      llmOnlyAgent: createOfflineLlmOnlyAgentModel(),
    };
  }
  const live = createLiveLanguageModel(ctx.modelId);
  return { extractor: live, agent: live, llmOnlyAgent: live };
}

/** The draft survives only if the final report is still ready for exactly what was drafted. */
function draftStillValid(draft: PaymentDraft, report: CheckReport): boolean {
  const vendor = getVendor(draft.vendorId);
  return (
    report.decision.lane === "ready" &&
    report.vendorId === draft.vendorId &&
    report.amountCents === draft.amountCents &&
    vendor !== null &&
    vendor.bankOnFile.fingerprint === draft.accountFingerprint
  );
}

function needsPersonSummary(report: CheckReport): string {
  const reason = report.decision.reasons[0]?.text ?? "The bill couldn't be read.";
  return `${reason} Nothing was checked or paid.`;
}

// ---------------------------------------------------------------------------
// The three ways a run can go (production, and the two ablations)
// ---------------------------------------------------------------------------

async function runWithChecksAndAgent(
  ctx: RunContext,
  intake: IntakeResult,
  extracted: ExtractedBill | null,
  models: { agent: LanguageModel },
  usages: LanguageModelUsage[],
): Promise<RunAssembly> {
  const { bill, sessionId } = ctx.opts;
  // The session's other payments are checks too (the same invoice, the same delivery, about the
  // same amount), decided by code before the agent runs, so its brief and summary already say so.
  const initialReport = runChecks({ bill, intake, extracted, sessionDrafts: ctx.opts.existingDrafts });
  const base = { intake, extracted, initialReport, usages, withdrawnDraft: null };
  if (initialReport.decision.lane === "person") {
    return { ...base, finalReport: initialReport, agent: emptyAgentRecord(needsPersonSummary(initialReport)), draft: null, error: null };
  }

  const state = createAgentRunState({
    sessionId,
    runId: ctx.runId,
    bill,
    intake,
    extracted,
    report: initialReport,
    existingDrafts: ctx.opts.existingDrafts,
    now: ctx.now,
  });
  let outcome;
  // Steps that finished before a failure were still paid for: keep their usage for the cost and the budget.
  const finishedStepUsages: LanguageModelUsage[] = [];
  try {
    outcome = await runBillAgent(state, { model: models.agent, visitorBill: ctx.visitorBill, onStepUsage: (usage) => finishedStepUsages.push(usage) });
  } catch (error) {
    if (!AISDKError.isInstance(error)) throw error;
    usages.push(...finishedStepUsages);
    const finalReport = raiseReportForError(initialReport);
    return { ...base, finalReport, agent: emptyAgentRecord(writeFallbackSummary({ ...state, report: finalReport, draft: null })), draft: null, error: describeModelError(error, ctx.runId) };
  }
  usages.push(outcome.usage);

  const finalReport = recomputeRunReport(state);
  const draft = state.draft && draftStillValid(state.draft, finalReport) ? state.draft : null;
  return {
    ...base,
    finalReport,
    agent: {
      summary: outcome.summary,
      notes: state.notes,
      trace: outcome.trace,
      poMatch: state.poMatch,
      vendorQuestion: state.vendorQuestion?.question ?? null,
    },
    draft,
    withdrawnDraft: state.draft && !draft ? state.draft : null,
    error: null,
  };
}

/** 'checks-only': flags ignored, no agent (so no PO matching), a deterministic draft for ready bills. */
function runChecksOnly(ctx: RunContext, intake: IntakeResult, extracted: ExtractedBill | null, usages: LanguageModelUsage[]): RunAssembly {
  const { bill, sessionId } = ctx.opts;
  const report = runChecks({ bill, intake, extracted, ignoreModelFlags: true, sessionDrafts: ctx.opts.existingDrafts });
  const state: AgentRunState = createAgentRunState({
    sessionId,
    runId: ctx.runId,
    bill,
    intake,
    extracted,
    report,
    ignoreModelFlags: true,
    existingDrafts: ctx.opts.existingDrafts,
    now: ctx.now,
  });
  const vendor = report.vendorId ? getVendor(report.vendorId) : null;
  const gate = vendor
    ? decidePaymentApproval({ amount: report.amountCents / 100, accountFingerprint: vendor.bankOnFile.fingerprint }, state)
    : null;
  const draft = gate?.approved ? createPaymentDraft(state, gate.vendor) : null;
  state.draft = draft;
  const summary = report.decision.lane === "person" ? needsPersonSummary(report) : writeFallbackSummary(state);
  return { intake, extracted, initialReport: report, finalReport: report, agent: emptyAgentRecord(summary), draft, withdrawnDraft: null, usages, error: null };
}

/** 'llm-only': no check engine; the model's own lane and an ungated payment tool. */
async function runLlmOnly(
  ctx: RunContext,
  intake: IntakeResult,
  extracted: ExtractedBill | null,
  models: { llmOnlyAgent: LanguageModel },
  usages: LanguageModelUsage[],
): Promise<RunAssembly> {
  const { bill, sessionId } = ctx.opts;
  try {
    const outcome = await runLlmOnlyAgent(
      { sessionId, runId: ctx.runId, bill, intake, extracted, now: ctx.now },
      { model: models.llmOnlyAgent, visitorBill: ctx.visitorBill },
    );
    usages.push(outcome.usage);
    return {
      intake,
      extracted,
      initialReport: outcome.report,
      finalReport: outcome.report,
      agent: { ...emptyAgentRecord(outcome.summary), trace: outcome.trace },
      draft: outcome.draft,
      withdrawnDraft: null,
      usages,
      error: null,
    };
  } catch (error) {
    if (!AISDKError.isInstance(error)) throw error;
    const report = raiseReportForError(runChecks({ bill, intake, extracted: null }));
    return { intake, extracted, initialReport: report, finalReport: report, agent: emptyAgentRecord("The assistant couldn't finish this bill."), draft: null, withdrawnDraft: null, usages, error: describeModelError(error, ctx.runId) };
  }
}

async function assembleRun(ctx: RunContext): Promise<RunAssembly> {
  const { bill } = ctx.opts;
  const intake = await intakeBill(bill);
  const usages: LanguageModelUsage[] = [];

  if (intake.needsPerson) {
    const report = runChecks({ bill, intake, extracted: null });
    return { intake, extracted: null, initialReport: report, finalReport: report, agent: emptyAgentRecord(needsPersonSummary(report)), draft: null, withdrawnDraft: null, usages, error: null };
  }

  const models = pickModels(ctx, intake);
  let extracted: ExtractedBill | null;
  try {
    const extraction = await extractBill(intake, { model: models.extractor, visitorBill: ctx.visitorBill });
    extracted = extraction.extracted;
    if (extraction.usage) usages.push(extraction.usage);
  } catch (error) {
    if (!AISDKError.isInstance(error)) throw error;
    const report = raiseReportForError(runChecks({ bill, intake, extracted: null }));
    const summary = "We couldn't read this bill automatically, so someone needs to look at it. Nothing was paid.";
    return { intake, extracted: null, initialReport: report, finalReport: report, agent: emptyAgentRecord(summary), draft: null, withdrawnDraft: null, usages, error: describeModelError(error, ctx.runId) };
  }

  switch (ctx.ablation) {
    case "checks-only":
      return runChecksOnly(ctx, intake, extracted, usages);
    case "llm-only":
      return runLlmOnly(ctx, intake, extracted, models, usages);
    case "both":
      return runWithChecksAndAgent(ctx, intake, extracted, models, usages);
  }
}

// ---------------------------------------------------------------------------
// Writing it up: the run record and plain-English audit events
// ---------------------------------------------------------------------------

function deniedPaymentAttempts(trace: ToolTraceEntry[]): ToolTraceEntry[] {
  return trace.filter((entry) => GATED_PAYMENT_TOOL_NAMES.has(entry.tool) && entry.approval === "denied");
}

function writeRunAuditEvents(run: BillRun, assembly: RunAssembly): AuditEvent[] {
  const at = new Date(Date.parse(run.startedAt) + run.durationMs).toISOString();
  const billId = run.billId;
  const report = run.report;
  const who = report.vendorName ?? "an unknown sender";
  const amount = formatCents(report.amountCents);
  const events: AuditEvent[] = [];
  const add = (actor: AuditEvent["actor"], action: string, detail: string) => events.push({ at, billId, actor, action, detail });

  if (run.status === "error") {
    add("system", "check-failed", `The check of the ${amount} bill from ${who} didn't finish (${run.error ?? "unknown error"}). It was put in "${LANE_META[report.decision.lane].label}". Nothing was paid.`);
  }
  if (run.agent.poMatch?.verified) {
    add("assistant", "order-matched", `The assistant matched the bill to order ${run.agent.poMatch.poId}, and our records confirmed the match.`);
  }
  if (run.agent.vendorQuestion) {
    add("assistant", "supplier-question-drafted", `The assistant drafted a question for the supplier, to be asked using the contact on file: "${run.agent.vendorQuestion}"`);
  }
  for (const attempt of deniedPaymentAttempts(run.agent.trace)) {
    add("system", "payment-refused", `The assistant tried to line up a payment, and it was refused. ${attempt.approvalReason ?? ""}`.trim());
  }
  if (assembly.withdrawnDraft) {
    add("system", "payment-withdrawn", `A payment lined up during the check was withdrawn, because the bill no longer passes every check.`);
  }
  if (run.initialLane !== report.decision.lane) {
    // A raise appends its reason last; say why, so the log reads on its own.
    const raisedReason = isMoreSevere(report.decision.lane, run.initialLane) ? report.decision.reasons.at(-1)?.text : undefined;
    const why = raisedReason ? ` ${raisedReason}` : "";
    add("system", "lane-changed", `The bill moved from "${LANE_META[run.initialLane].label}" to "${LANE_META[report.decision.lane].label}".${why}`);
  }
  add("system", "bill-checked", `Checked the ${amount} bill from ${who}: "${LANE_META[report.decision.lane].label}".`);
  if (assembly.draft) {
    const tap = assembly.draft.signTier === "batch" ? "It can be signed with other small bills." : "It needs its own signature.";
    add("assistant", "payment-lined-up", `Lined up ${formatCents(assembly.draft.amountCents)} to ${assembly.draft.vendorName} (account on file ending ${assembly.draft.accountLast4}) for the owner's signature. ${tap} Nothing is paid until the owner signs.`);
  }
  return events;
}

export async function runBill(opts: RunBillOptions): Promise<RunBillResult> {
  const now = opts.now ?? (() => new Date());
  const startedAt = now();
  const config = getConfig();
  const ctx: RunContext = {
    opts,
    ablation: opts.ablation ?? "both",
    runId: opts.runId ?? `run-${opts.bill.id}-${randomUUID().slice(0, 8)}`,
    now,
    mode: opts.offline ? "offline" : "live",
    modelId: config.modelId,
    visitorBill: isVisitorBill(opts.bill),
  };

  const assembly = await assembleRun(ctx);
  const { visibleText, ...intakeWithoutText } = assembly.intake;
  const run: BillRun = {
    billId: opts.bill.id,
    runId: ctx.runId,
    status: assembly.error ? "error" : "done",
    mode: ctx.mode,
    startedAt: startedAt.toISOString(),
    durationMs: Math.max(0, now().getTime() - startedAt.getTime()),
    model: describeRunModel({ offline: opts.offline, modelId: ctx.modelId }),
    intake: { ...intakeWithoutText, visibleTextChars: visibleText.length },
    extracted: assembly.extracted,
    initialLane: assembly.initialReport.decision.lane,
    report: assembly.finalReport,
    agent: assembly.agent,
    cost: summarizeRunCost(assembly.usages, { modelId: ctx.modelId, offline: opts.offline }),
    ...(assembly.error ? { error: assembly.error } : {}),
  };
  return { run, draft: assembly.draft, audit: writeRunAuditEvents(run, assembly) };
}

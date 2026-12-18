/**
 * The tool-using agent: a ToolLoopAgent that sees only the brief (typed fields + check results),
 * acts through the run's tools, and is gated by the payment policy. Also turns the run's steps
 * into the owner-visible tool trace. OWNER: agent module.
 */
import { isStepCount, ToolLoopAgent, type LanguageModel, type LanguageModelUsage, type StepResult, type ToolSet } from "ai";
import { LANE_META } from "@/lib/domain/lanes";
import { formatCents } from "@/lib/domain/money";
import type { ToolTraceEntry } from "@/lib/domain/types";
import { telemetryFor } from "@/lib/platform/telemetry";
import { findSupplierOnFileToContact, type SupplierOnFileToContact } from "@/lib/payments/contact";
import { buildAgentBrief } from "./brief";
import { AGENT_PROVIDER_OPTIONS } from "./model";
import { createBillToolApproval } from "./policy";
import { AGENT_INSTRUCTIONS } from "./prompts";
import type { AgentRunState } from "./run-state";
import { createBillTools } from "./tools";

export const AGENT_MAX_STEPS = 10;
export const AGENT_MAX_OUTPUT_TOKENS = 1_200;
export const MAX_SUMMARY_CHARS = 400;

/** The tool whose calls are gated by the payment policy. */
export const GATED_PAYMENT_TOOL_NAMES: ReadonlySet<string> = new Set(["queue_payment_for_signature", "queue_payment"]);

// ---------------------------------------------------------------------------
// Capping and summarizing for the trace
// ---------------------------------------------------------------------------

const TRACE_MAX_STRING_CHARS = 160;
const TRACE_MAX_ARRAY_ITEMS = 8;
const TRACE_MAX_OBJECT_KEYS = 16;
const TRACE_MAX_DEPTH = 6;

/** A JSON-safe, size-capped copy of a value for the "Under the hood" trace. */
export function capTraceValue(value: unknown, depth = 0): unknown {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") return value.length > TRACE_MAX_STRING_CHARS ? `${value.slice(0, TRACE_MAX_STRING_CHARS - 1)}…` : value;
  if (value === undefined || typeof value === "function" || typeof value === "symbol" || typeof value === "bigint") return null;
  if (depth >= TRACE_MAX_DEPTH) return "…";
  if (Array.isArray(value)) {
    const items = value.slice(0, TRACE_MAX_ARRAY_ITEMS).map((item) => capTraceValue(item, depth + 1));
    if (value.length > TRACE_MAX_ARRAY_ITEMS) items.push(`… ${value.length - TRACE_MAX_ARRAY_ITEMS} more`);
    return items;
  }
  if (value instanceof Error) return { error: capTraceValue(value.message, depth + 1) };
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
  const capped: Record<string, unknown> = {};
  for (const [key, v] of entries.slice(0, TRACE_MAX_OBJECT_KEYS)) capped[key] = capTraceValue(v, depth + 1);
  if (entries.length > TRACE_MAX_OBJECT_KEYS) capped["…"] = `${entries.length - TRACE_MAX_OBJECT_KEYS} more fields`;
  return capped;
}

function describeToolError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : "The tool failed.";
}

/** A payment tool that refused at execution time (the in-tool re-check) reports `queued: false`. */
function readExecutionRefusal(output: unknown): string | null {
  if (typeof output !== "object" || output === null) return null;
  const record = output as { queued?: unknown; refused?: unknown };
  return record.queued === false && typeof record.refused === "string" ? record.refused : null;
}

/**
 * One entry per tool call, in order: capped input and output, and for the payment tool the
 * approval decision with its reason. A denied call has no output; the model saw an
 * 'execution-denied' tool result carrying the reason instead.
 */
export function buildToolTrace<TOOLS extends ToolSet>(steps: ReadonlyArray<StepResult<TOOLS>>): ToolTraceEntry[] {
  const trace: ToolTraceEntry[] = [];
  const byCallId = new Map<string, ToolTraceEntry>();
  steps.forEach((step, index) => {
    for (const part of step.content) {
      if (part.type === "tool-call") {
        const entry: ToolTraceEntry = {
          step: index + 1,
          tool: part.toolName,
          input: capTraceValue(part.input),
          output: null,
          approval: "n/a",
        };
        trace.push(entry);
        byCallId.set(part.toolCallId, entry);
      } else if (part.type === "tool-approval-response") {
        const entry = byCallId.get(part.toolCall.toolCallId);
        if (!entry) continue;
        entry.approval = part.approved ? "approved" : "denied";
        if (part.reason) entry.approvalReason = part.reason;
        if (!part.approved) entry.output = { denied: true, reason: part.reason ?? "Not allowed." };
      } else if (part.type === "tool-result") {
        const entry = byCallId.get(part.toolCallId);
        if (!entry) continue;
        entry.output = capTraceValue(part.output);
        const refusal = GATED_PAYMENT_TOOL_NAMES.has(entry.tool) ? readExecutionRefusal(part.output) : null;
        if (refusal) {
          entry.approval = "denied";
          entry.approvalReason = refusal;
        }
      } else if (part.type === "tool-error") {
        const entry = byCallId.get(part.toolCallId);
        if (entry) entry.output = { error: capTraceValue(describeToolError(part.error)) };
      }
    }
  });
  return trace;
}

// ---------------------------------------------------------------------------
// The card summary
// ---------------------------------------------------------------------------

/** Plain text for the card: no markdown, one paragraph, at most 400 characters. */
export function toPlainCardSummary(text: string): string {
  const plain = text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_#`>|~]/g, "")
    .replace(/^\s*[-•]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= MAX_SUMMARY_CHARS) return plain;
  const cut = plain.slice(0, MAX_SUMMARY_CHARS - 1);
  const lastSentenceEnd = cut.lastIndexOf(". ");
  return lastSentenceEnd > MAX_SUMMARY_CHARS / 2 ? cut.slice(0, lastSentenceEnd + 1) : `${cut.trimEnd()}…`;
}

/** Used when the model ends without a usable summary. Written by code from the final state. */
export function writeFallbackSummary(state: AgentRunState): string {
  const { report } = state;
  const amount = formatCents(report.amountCents);
  const who = report.vendorName ?? "an unknown sender";
  const lane = report.decision.lane;
  const firstReason = report.decision.reasons[0]?.text ?? "";
  if (lane === "ready" && state.draft) return toPlainCardSummary(`The bill from ${who} for ${amount} passed every check. A payment is lined up for your signature.`);
  if (lane === "ready") return toPlainCardSummary(`The bill from ${who} for ${amount} passed every check. No payment has been lined up yet.`);
  return toPlainCardSummary(`${LANE_META[lane].label}: the bill from ${who} for ${amount}. ${firstReason}`);
}

// ---------------------------------------------------------------------------
// Running the agent
// ---------------------------------------------------------------------------

export interface BillAgentOutcome {
  summary: string;
  trace: ToolTraceEntry[];
  usage: LanguageModelUsage;
}

export interface RunBillAgentOptions {
  model: LanguageModel;
  visitorBill: boolean;
  /**
   * Called with each step's token usage as the step ends, so a run that fails partway still
   * accounts for the steps it already paid for (the result's total is never seen then).
   */
  onStepUsage?: (usage: LanguageModelUsage) => void;
}

export function findSupplierToContactForRun(state: AgentRunState): SupplierOnFileToContact | null {
  return findSupplierOnFileToContact({
    vendorId: state.report.vendorId,
    sender: state.intake.sender,
    printedVendorName: state.extracted?.vendorName ?? null,
  });
}

/** Runs the agent once over the run state. Tools mutate the state; the result carries the trace. */
export async function runBillAgent(state: AgentRunState, opts: RunBillAgentOptions): Promise<BillAgentOutcome> {
  const tools = createBillTools(state);
  const agent = new ToolLoopAgent({
    model: opts.model,
    instructions: AGENT_INSTRUCTIONS,
    tools,
    toolApproval: createBillToolApproval(state),
    stopWhen: isStepCount(AGENT_MAX_STEPS),
    toolCallConcurrency: 1,
    providerOptions: AGENT_PROVIDER_OPTIONS,
    telemetry: telemetryFor("ap-agent", { visitorBill: opts.visitorBill }),
    maxOutputTokens: AGENT_MAX_OUTPUT_TOKENS,
    onStepEnd: (step) => opts.onStepUsage?.(step.usage),
  });
  const brief = buildAgentBrief({ extracted: state.extracted, report: state.report, supplierToContact: findSupplierToContactForRun(state) });
  const result = await agent.generate({ prompt: brief });
  const summary = toPlainCardSummary(result.text);
  return {
    summary: summary || writeFallbackSummary(state),
    trace: buildToolTrace(result.steps),
    usage: result.usage,
  };
}

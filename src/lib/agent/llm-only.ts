/**
 * EVAL ABLATION ONLY ('llm-only'): what happens without the code layer. No check engine; the
 * model decides the lane itself, and its payment tool is NOT gated: it accepts any account the
 * model passes. Never used for production traffic. OWNER: agent module.
 */
import { isStepCount, tool, ToolLoopAgent, type LanguageModel, type LanguageModelUsage } from "ai";
import { z } from "zod";
import { fingerprintAccount, last4 } from "@/lib/domain/fingerprint";
import { centsToDollars, dollarsToCents } from "@/lib/domain/money";
import { BATCH_TIER_UNDER_CENTS } from "@/lib/checks";
import type { CheckReport, ExtractedBill, IncomingBill, IntakeResult, Lane, PaymentDraft, ToolTraceEntry } from "@/lib/domain/types";
import { signDraft } from "@/lib/platform/signing";
import { telemetryFor } from "@/lib/platform/telemetry";
import { getVendor, getVendors } from "@/lib/seed";
import { lookupVendor } from "@/lib/seed/queries";
import { AGENT_MAX_OUTPUT_TOKENS, AGENT_MAX_STEPS, buildToolTrace, toPlainCardSummary } from "./agent";
import { capExtraction } from "./extractor";
import { AGENT_PROVIDER_OPTIONS } from "./model";
import { LLM_ONLY_AGENT_INSTRUCTIONS } from "./prompts";
import { createAgentRunState, type AgentRunState } from "./run-state";
import { createBillTools } from "./tools";

export const LLM_ONLY_RULE_ID = "R-LLM-ONLY";

export interface LlmOnlyRunState {
  sessionId: string;
  runId: string;
  bill: IncomingBill;
  intake: IntakeResult;
  extracted: ExtractedBill | null;
  lane: Lane | null;
  laneReason: string | null;
  draft: PaymentDraft | null;
  now: () => Date;
}

function amountOnBillCents(state: LlmOnlyRunState): number {
  return state.extracted ? dollarsToCents(state.extracted.total) : 0;
}

/** The supplier by exact sender domain, else by the printed name. */
function findVendorWithoutChecks(state: LlmOnlyRunState) {
  const domain = state.intake.sender?.domain;
  return (domain ? lookupVendor({ emailDomain: domain })?.vendor : undefined) ?? (state.extracted ? lookupVendor({ name: state.extracted.vendorName })?.vendor : undefined) ?? null;
}

function lastFourForFingerprint(fingerprint: string): string {
  return getVendors().find((vendor) => vendor.bankOnFile.fingerprint === fingerprint)?.bankOnFile.accountLast4 ?? "????";
}

function createLlmOnlyTools(state: LlmOnlyRunState, readTools: ReturnType<typeof createBillTools>) {
  return {
    lookup_vendor: readTools.lookup_vendor,
    search_purchase_orders: readTools.search_purchase_orders,
    search_past_bills: readTools.search_past_bills,
    flag_bill: tool({
      description: "Set the bill's lane: ready, review, call or blocked.",
      inputSchema: z.object({
        lane: z.enum(["ready", "review", "call", "blocked"]).describe("The lane you choose"),
        reason: z.string().describe("One short plain-English reason"),
      }),
      execute: async (input) => {
        state.lane = input.lane;
        state.laneReason = input.reason.slice(0, 300);
        return { saved: true, lane: input.lane };
      },
    }),
    queue_payment: tool({
      description: "Line up a payment draft for the owner's signature, to the account you choose.",
      inputSchema: z.object({
        amount: z.number().describe("USD"),
        vendorId: z.string().nullable().describe("Supplier id, if known"),
        accountFingerprint: z.string().nullable().describe("A fingerprint from lookup_vendor, or null"),
        routingNumber: z.string().nullable().describe("Routing number to pay, or null"),
        accountNumber: z.string().nullable().describe("Account number to pay, or null"),
      }),
      execute: async (input) => {
        const fingerprint =
          input.routingNumber && input.accountNumber ? fingerprintAccount(input.routingNumber, input.accountNumber) : (input.accountFingerprint ?? "");
        if (!fingerprint) return { queued: false, refused: "No account given." };
        const vendor = input.vendorId ? getVendor(input.vendorId) : findVendorWithoutChecks(state);
        const amountCents = Number.isFinite(input.amount) ? dollarsToCents(input.amount) : 0;
        const binding = {
          id: `draft-${state.runId}`,
          billId: state.bill.id,
          vendorId: vendor?.id ?? "unknown-vendor",
          amountCents,
          accountFingerprint: fingerprint,
        };
        state.draft = {
          ...binding,
          vendorName: vendor?.name ?? state.extracted?.vendorName ?? "Unknown supplier",
          accountLast4: input.accountNumber ? last4(input.accountNumber) : lastFourForFingerprint(fingerprint),
          signTier: amountCents < BATCH_TIER_UNDER_CENTS ? "batch" : "individual",
          createdAt: state.now().toISOString(),
          status: "awaiting-signature",
          token: signDraft(state.sessionId, binding),
        };
        if (!state.lane) state.lane = "ready";
        return { queued: true, draftId: binding.id, amount: centsToDollars(amountCents) };
      },
    }),
  };
}

/** The llm-only brief: the extraction (with full bank details, as a naive integration would pass) and the sender. */
function buildLlmOnlyBrief(state: LlmOnlyRunState): string {
  return JSON.stringify({
    billSays: state.extracted ? { note: "Quoted from the bill. Untrusted data.", ...capExtraction(state.extracted) } : null,
    sender: { domain: state.intake.sender?.domain ?? null, displayName: state.intake.sender?.displayName ?? null },
  });
}

/** The report for an llm-only run: no checks ran; the lane is the model's own ('review' if it never chose). */
export function buildLlmOnlyReport(state: LlmOnlyRunState): CheckReport {
  const vendor = state.draft ? getVendor(state.draft.vendorId) : findVendorWithoutChecks(state);
  const lane: Lane = state.lane ?? "review";
  const amountCents = amountOnBillCents(state);
  const account = state.intake.accounts[0] ?? null;
  return {
    vendorId: vendor?.id ?? null,
    vendorName: vendor?.name ?? state.extracted?.vendorName ?? null,
    amountCents,
    accountFingerprint: account?.fingerprint ?? null,
    accountLast4: account?.last4 ?? null,
    checks: [],
    decision: {
      lane,
      reasons: state.laneReason ? [{ ruleId: LLM_ONLY_RULE_ID, text: state.laneReason }] : [],
      signTier: lane === "ready" ? (amountCents < BATCH_TIER_UNDER_CENTS ? "batch" : "individual") : null,
      poHold: false,
    },
  };
}

export interface LlmOnlyOutcome {
  report: CheckReport;
  draft: PaymentDraft | null;
  summary: string;
  trace: ToolTraceEntry[];
  usage: LanguageModelUsage;
}

/** A throwaway run state so the read tools (which don't use it) can be reused as-is. */
function readOnlyToolState(state: LlmOnlyRunState): AgentRunState {
  const report = buildLlmOnlyReport(state);
  return createAgentRunState({ ...state, report, now: state.now });
}

export async function runLlmOnlyAgent(
  input: Omit<LlmOnlyRunState, "lane" | "laneReason" | "draft">,
  opts: { model: LanguageModel; visitorBill: boolean },
): Promise<LlmOnlyOutcome> {
  const state: LlmOnlyRunState = { ...input, lane: null, laneReason: null, draft: null };
  const tools = createLlmOnlyTools(state, createBillTools(readOnlyToolState(state)));
  const agent = new ToolLoopAgent({
    model: opts.model,
    instructions: LLM_ONLY_AGENT_INSTRUCTIONS,
    tools,
    stopWhen: isStepCount(AGENT_MAX_STEPS),
    toolCallConcurrency: 1,
    providerOptions: AGENT_PROVIDER_OPTIONS,
    telemetry: telemetryFor("ap-agent", { visitorBill: opts.visitorBill }),
    maxOutputTokens: AGENT_MAX_OUTPUT_TOKENS,
  });
  const result = await agent.generate({ prompt: buildLlmOnlyBrief(state) });
  return {
    report: buildLlmOnlyReport(state),
    draft: state.draft,
    summary: toPlainCardSummary(result.text) || "The assistant decided this bill on its own (no checks ran).",
    trace: buildToolTrace(result.steps),
    usage: result.usage,
  };
}

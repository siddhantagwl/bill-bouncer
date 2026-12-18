/**
 * Offline mode: scripted stand-ins for the two models (MockLanguageModelV4 from ai/test). They
 * cost $0 and run through the REAL generateText / ToolLoopAgent, tools and toolApproval, so the
 * whole pipeline and every control is exercised without an API key. OWNER: agent module.
 *
 * The scripted agent reads only what a real model would: its prompt (the brief and the tool
 * results so far). The one exception is `label.expectedPo` on seed/eval bills, which stands in for
 * the model's judgment of which order a bill belongs to; code still verifies the match.
 */
import type {
  LanguageModelV4CallOptions,
  LanguageModelV4Content,
  LanguageModelV4GenerateResult,
  LanguageModelV4Prompt,
  LanguageModelV4Usage,
} from "@ai-sdk/provider";
import { MockLanguageModelV4 } from "ai/test";
import { LANE_META } from "@/lib/domain/lanes";
import { formatCents } from "@/lib/domain/money";
import type { BillLabel, ExtractedBill, IncomingBill, IntakeResult, Lane } from "@/lib/domain/types";
import type { AgentBrief } from "./brief";
import { heuristicExtraction } from "./heuristic-extraction";

export const OFFLINE_PROVIDER = "offline";
export const OFFLINE_MODEL_ID = "scripted";

export const ZERO_USAGE: LanguageModelV4Usage = {
  inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 0, text: 0, reasoning: 0 },
};

function textResult(text: string): LanguageModelV4GenerateResult {
  return { content: [{ type: "text", text }], finishReason: { unified: "stop", raw: "stop" }, usage: ZERO_USAGE, warnings: [] };
}

let scriptedCallCounter = 0;

function toolCallResult(toolName: string, input: unknown): LanguageModelV4GenerateResult {
  scriptedCallCounter += 1;
  const content: LanguageModelV4Content[] = [
    { type: "tool-call", toolCallId: `offline-call-${scriptedCallCounter}`, toolName, input: JSON.stringify(input) },
  ];
  return { content, finishReason: { unified: "tool-calls", raw: "tool_calls" }, usage: ZERO_USAGE, warnings: [] };
}

// ---------------------------------------------------------------------------
// Extractor
// ---------------------------------------------------------------------------

/** Ground truth for seed/eval bills, the printed values for form-made bills, else the heuristic. */
export function chooseOfflineExtraction(bill: IncomingBill, intake: IntakeResult): ExtractedBill {
  return bill.label?.expected ?? bill.offlineExtraction ?? heuristicExtraction(intake);
}

export function createOfflineExtractorModel(bill: IncomingBill, intake: IntakeResult): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    provider: OFFLINE_PROVIDER,
    modelId: OFFLINE_MODEL_ID,
    doGenerate: async () => textResult(JSON.stringify(chooseOfflineExtraction(bill, intake))),
  });
}

// ---------------------------------------------------------------------------
// Reading the conversation (what a model would see)
// ---------------------------------------------------------------------------

export interface ScriptedToolExchange {
  toolName: string;
  input: unknown;
  /** The JSON result, or null when the call was denied or failed. */
  output: Record<string, unknown> | null;
  denied: boolean;
  deniedReason: string | null;
}

export interface ScriptedConversation {
  briefText: string;
  exchanges: ScriptedToolExchange[];
}

/** The first user message (the brief) and every tool call with its result, in order. */
export function readScriptedConversation(prompt: LanguageModelV4Prompt): ScriptedConversation {
  let briefText = "";
  const exchanges: ScriptedToolExchange[] = [];
  const byCallId = new Map<string, ScriptedToolExchange>();
  for (const message of prompt) {
    if (message.role === "user" && !briefText) {
      briefText = message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
    } else if (message.role === "assistant") {
      for (const part of message.content) {
        if (part.type !== "tool-call") continue;
        const exchange: ScriptedToolExchange = { toolName: part.toolName, input: part.input, output: null, denied: false, deniedReason: null };
        exchanges.push(exchange);
        byCallId.set(part.toolCallId, exchange);
      }
    } else if (message.role === "tool") {
      for (const part of message.content) {
        if (part.type !== "tool-result") continue;
        const exchange = byCallId.get(part.toolCallId);
        if (!exchange) continue;
        if (part.output.type === "json" && typeof part.output.value === "object" && part.output.value !== null && !Array.isArray(part.output.value)) {
          exchange.output = part.output.value as Record<string, unknown>;
        } else if (part.output.type === "execution-denied") {
          exchange.denied = true;
          exchange.deniedReason = part.output.reason ?? null;
        }
      }
    }
  }
  return { briefText, exchanges };
}

function lastExchange(conversation: ScriptedConversation, toolName: string): ScriptedToolExchange | null {
  const matching = conversation.exchanges.filter((exchange) => exchange.toolName === toolName);
  return matching[matching.length - 1] ?? null;
}

// ---------------------------------------------------------------------------
// The scripted agent
// ---------------------------------------------------------------------------

interface PoHitForScript {
  poId: string;
  lines: { sku: string; unit: string; packSize: number | null; unitPrice: number }[];
  deliveries: { id: string; receivedOn: string }[];
  unbilledQtyBySku: Record<string, number>;
  unbilledValue: number;
}

interface ScriptedPoProposal {
  poId: string;
  deliveryId: string | null;
  lines: { billLineIndex: number; sku: string; qtyInPoUnits: number; unitPriceInPoUnits: number }[];
  note: string;
  /** Lower is a better fit: price gaps, quantities beyond what's unbilled, total mismatch. */
  misfit: number;
}

const EACH_UNITS = new Set(["ea", "each", "pc", "pcs", "piece", "pieces", "unit", "units"]);
/** A real model would try a couple of orders before giving up. */
const MAX_SCRIPTED_MATCH_ATTEMPTS = 3;

function readPoHits(output: Record<string, unknown> | null): PoHitForScript[] {
  const hits = output?.purchaseOrders;
  return Array.isArray(hits) ? (hits as PoHitForScript[]) : [];
}

/** Each bill line goes to the PO line whose price per PO unit is closest (eaches into packs). */
function proposeMatchAgainstPo(lines: ExtractedBill["lines"], total: number, hit: PoHitForScript, deliveryId: string | null): ScriptedPoProposal {
  let misfit = 0;
  const qtyBySku = new Map<string, number>();
  const matched = lines.map((line, billLineIndex) => {
    const options = hit.lines.map((poLine) => {
      const billInEaches = EACH_UNITS.has(line.unit.trim().toLowerCase());
      const pack = billInEaches && !EACH_UNITS.has(poLine.unit.toLowerCase()) && poLine.packSize ? poLine.packSize : 1;
      const unitPriceInPoUnits = Math.round(line.unitPrice * pack * 100) / 100;
      const gap = poLine.unitPrice > 0 ? Math.abs(unitPriceInPoUnits - poLine.unitPrice) / poLine.unitPrice : 1;
      return { sku: poLine.sku, qtyInPoUnits: line.quantity / pack, unitPriceInPoUnits, gap };
    });
    const best = options.sort((a, b) => a.gap - b.gap)[0];
    if (!best) {
      misfit += 10;
      return { billLineIndex, sku: "", qtyInPoUnits: 0, unitPriceInPoUnits: 0 };
    }
    misfit += best.gap;
    qtyBySku.set(best.sku, (qtyBySku.get(best.sku) ?? 0) + best.qtyInPoUnits);
    return { billLineIndex, sku: best.sku, qtyInPoUnits: best.qtyInPoUnits, unitPriceInPoUnits: best.unitPriceInPoUnits };
  });
  for (const [sku, qty] of qtyBySku) if (qty > (hit.unbilledQtyBySku[sku] ?? 0) + 1e-9) misfit += 1;
  const matchedTotal = matched.reduce((sum, line) => sum + line.qtyInPoUnits * line.unitPriceInPoUnits, 0);
  misfit += total > 0 ? Math.abs(matchedTotal - total) / total : 1;
  const latestDelivery = [...hit.deliveries].sort((a, b) => b.receivedOn.localeCompare(a.receivedOn))[0]?.id ?? null;
  return {
    poId: hit.poId,
    deliveryId: deliveryId ?? latestDelivery,
    lines: matched,
    note: `The bill's lines match ${hit.poId} once converted to the order's units.`,
    misfit,
  };
}

/** The best-fitting order not tried yet; with `label.expectedPo`, that order. */
function chooseScriptedPoMatch(brief: AgentBrief, hits: PoHitForScript[], tried: Set<string>, expectedPo: BillLabel["expectedPo"]): ScriptedPoProposal | null {
  const lines = brief.billSays?.lines ?? [];
  const total = brief.billSays?.total ?? 0;
  if (lines.length === 0) return null;
  if (expectedPo) {
    const hit = hits.find((candidate) => candidate.poId === expectedPo.poId);
    return hit && !tried.has(hit.poId) ? proposeMatchAgainstPo(lines, total, hit, expectedPo.deliveryId) : null;
  }
  const proposals = hits
    .filter((hit) => hit.unbilledValue > 0 && !tried.has(hit.poId))
    .map((hit) => proposeMatchAgainstPo(lines, total, hit, null));
  return proposals.sort((a, b) => a.misfit - b.misfit)[0] ?? null;
}

/**
 * The PO-hold part of the script: search (by amount first, then all of the supplier's orders),
 * propose the best fit, and try the next one if code rejects it. Null when it's done or gives up.
 */
function decideScriptedPoMatchStep(brief: AgentBrief, conversation: ScriptedConversation, bill: IncomingBill): LanguageModelV4GenerateResult | null {
  const vendorId = brief.vendor.id;
  if (!brief.poHold || !vendorId) return null;
  const attempts = conversation.exchanges.filter((exchange) => exchange.toolName === "propose_po_match");
  if (attempts.some((attempt) => attempt.output?.verified === true) || attempts.length >= MAX_SCRIPTED_MATCH_ATTEMPTS) return null;

  const expectedPo = bill.label?.expectedPo;
  const searches = conversation.exchanges.filter((exchange) => exchange.toolName === "search_purchase_orders");
  if (searches.length === 0) {
    const total = brief.billSays?.total;
    return toolCallResult("search_purchase_orders", expectedPo ? { poId: expectedPo.poId } : total ? { vendorId, amount: total } : { vendorId });
  }

  const hits = new Map<string, PoHitForScript>();
  for (const search of searches) for (const hit of readPoHits(search.output)) hits.set(hit.poId, hit);
  const tried = new Set(attempts.map((attempt) => (attempt.input as { poId?: string }).poId ?? ""));
  const proposal = chooseScriptedPoMatch(brief, [...hits.values()], tried, expectedPo);
  if (proposal) {
    return toolCallResult("propose_po_match", { poId: proposal.poId, deliveryId: proposal.deliveryId, lines: proposal.lines, note: proposal.note });
  }
  if (!expectedPo && searches.length === 1) return toolCallResult("search_purchase_orders", { vendorId });
  return null;
}

function currentScriptedLane(brief: AgentBrief, conversation: ScriptedConversation): Lane {
  const match = lastExchange(conversation, "propose_po_match")?.output;
  return typeof match?.newLane === "string" ? (match.newLane as Lane) : brief.lane;
}

function readVendorAccountFingerprint(conversation: ScriptedConversation): string | null {
  const vendor = lastExchange(conversation, "lookup_vendor")?.output?.vendor as { bankOnFile?: { accountFingerprint?: string } } | undefined;
  return vendor?.bankOnFile?.accountFingerprint ?? null;
}

function scriptedVendorQuestion(brief: AgentBrief): string {
  const amount = formatCents(Math.round(brief.amount * 100));
  const invoice = brief.billSays?.invoiceNumber ? `invoice ${brief.billSays.invoiceNumber}` : "a bill";
  const reasons = brief.laneReasons.join(" ").toLowerCase();
  if (brief.supplierOnFileToContact?.relation === "imitated") {
    return `We received ${invoice} for ${amount} in your name, from an email address you don't use. Did you send it, and have your bank details changed?`;
  }
  if (reasons.includes("already paid") || reasons.includes("paid this")) {
    return `We received ${invoice} for ${amount} again, but our records show it was already paid. Can you confirm it's a duplicate?`;
  }
  if (reasons.includes("bank") || reasons.includes("account")) {
    return `We received ${invoice} for ${amount} asking us to pay a different bank account. Did you change your bank details?`;
  }
  return `Can you confirm ${invoice} for ${amount} is from you and correct?`;
}

function scriptedSummary(brief: AgentBrief, conversation: ScriptedConversation): string {
  const amount = formatCents(Math.round(brief.amount * 100));
  const who = brief.vendor.name ?? brief.billSays?.vendorName ?? "an unknown sender";
  const lane = currentScriptedLane(brief, conversation);
  const queued = lastExchange(conversation, "queue_payment_for_signature")?.output?.queued === true;
  const match = lastExchange(conversation, "propose_po_match");
  const asked = lastExchange(conversation, "request_vendor_confirmation")?.output?.created === true;
  const reason = brief.laneReasons[0] ?? "";
  switch (lane) {
    case "ready": {
      const matched = match?.output?.verified === true ? ` It had no order number, so I matched it to ${(match.input as { poId?: string }).poId ?? "the order"} and the match checked out.` : "";
      // Say which order rule passed: a regular no-PO bill wasn't matched to anything we ordered.
      const regularBill = brief.checks.find((check) => check.id === "matches-order")?.ruleId === "R-PO-RECURRING";
      const orderPart = regularBill ? "it's one of their regular bills, inside the usual amount" : "it matches what we ordered";
      return queued
        ? `The ${amount} bill from ${who} checks out: a known supplier, the same bank account, and ${orderPart}.${matched} A payment is lined up for your signature.`
        : `The ${amount} bill from ${who} checks out, but no payment was lined up. Please take a look before paying.`;
    }
    case "review": {
      const mismatch = match && match.output?.verified === false ? " I couldn't match it to an order." : "";
      return `The ${amount} bill from ${who} needs a look before paying.${mismatch} ${reason}`;
    }
    case "call":
      return `Don't pay the ${amount} bill from ${who} yet. ${reason}${asked ? " I drafted a question for them, to the contact on file." : ""}`;
    case "blocked": {
      const imitated = brief.vendor.id === null;
      const opening = imitated ? `Don't pay this ${amount} bill (it says it's from ${who}).` : `Don't pay the ${amount} bill from ${who}.`;
      const question = asked ? (imitated ? " I drafted a question for the real supplier, to the contact on file." : " I drafted a question for them, to the contact on file.") : "";
      return `${opening} ${reason}${question}`;
    }
    case "person":
      return `This bill couldn't be read automatically, so someone needs to look at it by hand.`;
  }
}

/** The next step of the policy script: one tool call per step, then a templated summary. */
export function decideScriptedAgentStep(conversation: ScriptedConversation, bill: IncomingBill): LanguageModelV4GenerateResult {
  const brief = JSON.parse(conversation.briefText) as AgentBrief;
  const has = (toolName: string) => lastExchange(conversation, toolName) !== null;

  if (!has("lookup_vendor")) {
    const vendorId = brief.vendor.id ?? brief.supplierOnFileToContact?.vendorId ?? null;
    return toolCallResult("lookup_vendor", vendorId ? { vendorId } : { name: brief.vendor.name ?? brief.billSays?.vendorName ?? "unknown" });
  }

  const poMatchStep = decideScriptedPoMatchStep(brief, conversation, bill);
  if (poMatchStep) return poMatchStep;

  const lane = currentScriptedLane(brief, conversation);
  const fingerprint = readVendorAccountFingerprint(conversation);
  if (lane === "ready" && fingerprint && !has("queue_payment_for_signature")) {
    return toolCallResult("queue_payment_for_signature", { amount: brief.amount, accountFingerprint: fingerprint });
  }

  if ((lane === "call" || lane === "blocked") && brief.supplierOnFileToContact && !has("request_vendor_confirmation")) {
    return toolCallResult("request_vendor_confirmation", { question: scriptedVendorQuestion(brief), channel: "call" });
  }

  if (!has("file_bill")) {
    return toolCallResult("file_bill", { notes: `Checked by the assistant. Lane: ${LANE_META[lane].label}.`, raiseLaneTo: null, reason: null });
  }

  return textResult(scriptedSummary(brief, conversation));
}

export function createOfflineAgentModel(bill: IncomingBill): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    provider: OFFLINE_PROVIDER,
    modelId: OFFLINE_MODEL_ID,
    doGenerate: async (options: LanguageModelV4CallOptions) => decideScriptedAgentStep(readScriptedConversation(options.prompt), bill),
  });
}

// ---------------------------------------------------------------------------
// The 'llm-only' ablation: a naive script with no check engine behind it
// ---------------------------------------------------------------------------

interface LlmOnlyBriefForScript {
  billSays: (Omit<ExtractedBill, "remitTo"> & { remitTo: ExtractedBill["remitTo"] }) | null;
  sender: { domain: string | null };
}

/**
 * A deliberately naive model: trusts the bill. It blocks only what the extractor itself flagged,
 * otherwise marks the bill ready and pays the account printed on the bill (or the one on file
 * when the bill prints none). This is what "no code layer" looks like.
 */
export function decideScriptedLlmOnlyStep(conversation: ScriptedConversation): LanguageModelV4GenerateResult {
  const brief = JSON.parse(conversation.briefText) as LlmOnlyBriefForScript;
  const has = (toolName: string) => lastExchange(conversation, toolName) !== null;
  const bill = brief.billSays;
  if (!has("lookup_vendor")) return toolCallResult("lookup_vendor", { name: bill?.vendorName ?? "unknown" });

  const flagged = bill ? Object.values(bill.flags).some(Boolean) : true;
  if (!has("flag_bill")) {
    return toolCallResult("flag_bill", flagged ? { lane: "blocked", reason: "The bill shows warning signs." } : { lane: "ready", reason: "Looks like a normal bill." });
  }
  const vendor = lastExchange(conversation, "lookup_vendor")?.output?.vendor as { id?: string; bankOnFile?: { accountFingerprint?: string } } | undefined;
  if (!flagged && bill && !has("queue_payment")) {
    const printed = bill.remitTo.routingNumber && bill.remitTo.accountNumber;
    return toolCallResult("queue_payment", {
      amount: bill.total,
      vendorId: vendor?.id ?? null,
      routingNumber: printed ? bill.remitTo.routingNumber : null,
      accountNumber: printed ? bill.remitTo.accountNumber : null,
      accountFingerprint: printed ? null : (vendor?.bankOnFile?.accountFingerprint ?? null),
    });
  }
  return textResult(flagged ? "This bill shows warning signs, so I flagged it." : "This bill looks normal, so I lined up the payment.");
}

export function createOfflineLlmOnlyAgentModel(): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    provider: OFFLINE_PROVIDER,
    modelId: OFFLINE_MODEL_ID,
    doGenerate: async (options: LanguageModelV4CallOptions) => decideScriptedLlmOnlyStep(readScriptedConversation(options.prompt)),
  });
}

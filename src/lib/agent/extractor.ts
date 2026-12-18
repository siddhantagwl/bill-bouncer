/**
 * The tool-less extractor: reads the bill's visible text and returns typed fields. It has no
 * tools, so whatever a scammer writes can't make it act. OWNER: agent module.
 */
import { generateText, NoObjectGeneratedError, NoOutputGeneratedError, Output, type LanguageModel, type LanguageModelUsage } from "ai";
import { ExtractedBillSchema, type ExtractedBill, type IntakeResult } from "@/lib/domain/types";
import { telemetryFor } from "@/lib/platform/telemetry";
import { EXTRACTOR_PROVIDER_OPTIONS } from "./model";
import { buildExtractorPrompt, EXTRACTOR_INSTRUCTIONS } from "./prompts";

export const EXTRACTOR_MAX_OUTPUT_TOKENS = 1_500;

/** Caps applied after parsing (the schema sent to the model has no length limits). */
export const EXTRACTION_CAPS = {
  nameChars: 80,
  descriptionChars: 120,
  evidenceChars: 160,
  shortFieldChars: 40,
  maxLines: 30,
  maxEvidence: 5,
} as const;

function capOneLine(value: string, maxChars: number): string {
  const oneLine = value.replace(/\s+/g, " ").trim();
  return oneLine.length > maxChars ? `${oneLine.slice(0, maxChars - 1)}…` : oneLine;
}

function capNullable(value: string | null, maxChars: number): string | null {
  return value === null ? null : capOneLine(value, maxChars);
}

function finiteOrZero(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

function finiteOrNull(value: number | null): number | null {
  return value === null || !Number.isFinite(value) ? null : value;
}

/**
 * Truncates every string (names 80, descriptions 120, evidence 160, ids and dates 40), keeps at
 * most 30 lines and 5 evidence quotes, and replaces non-finite numbers. Flags pass through as-is.
 */
export function capExtraction(extracted: ExtractedBill): ExtractedBill {
  const c = EXTRACTION_CAPS;
  return {
    vendorName: capOneLine(extracted.vendorName, c.nameChars),
    invoiceNumber: capNullable(extracted.invoiceNumber, c.shortFieldChars),
    invoiceDate: capNullable(extracted.invoiceDate, c.shortFieldChars),
    dueDate: capNullable(extracted.dueDate, c.shortFieldChars),
    poNumber: capNullable(extracted.poNumber, c.shortFieldChars),
    lines: extracted.lines.slice(0, c.maxLines).map((line) => ({
      description: capOneLine(line.description, c.descriptionChars),
      quantity: finiteOrZero(line.quantity),
      unit: capOneLine(line.unit, c.shortFieldChars),
      unitPrice: finiteOrZero(line.unitPrice),
      amount: finiteOrZero(line.amount),
    })),
    subtotal: finiteOrNull(extracted.subtotal),
    tax: finiteOrNull(extracted.tax),
    total: finiteOrZero(extracted.total),
    remitTo: {
      bankName: capNullable(extracted.remitTo.bankName, c.nameChars),
      routingNumber: capNullable(extracted.remitTo.routingNumber, c.shortFieldChars),
      accountNumber: capNullable(extracted.remitTo.accountNumber, c.shortFieldChars),
      payByLink: extracted.remitTo.payByLink,
    },
    flags: { ...extracted.flags },
    flagEvidence: extracted.flagEvidence.slice(0, c.maxEvidence).map((quote) => capOneLine(quote, c.evidenceChars)),
  };
}

export interface ExtractBillOptions {
  model: LanguageModel;
  /** Visitor bills record neither inputs nor outputs in traces. */
  visitorBill: boolean;
}

export interface ExtractBillResult {
  /** Null when the model's answer couldn't be parsed into the schema. */
  extracted: ExtractedBill | null;
  usage: LanguageModelUsage | null;
}

/**
 * One generateText call with a strict output schema and no tools. API failures propagate (the
 * pipeline turns them into an error run); an unparseable answer gives `extracted: null`, which
 * the check engine treats conservatively (never ready).
 */
export async function extractBill(intake: IntakeResult, opts: ExtractBillOptions): Promise<ExtractBillResult> {
  let result;
  try {
    result = await generateText({
      model: opts.model,
      instructions: EXTRACTOR_INSTRUCTIONS,
      prompt: buildExtractorPrompt(intake.visibleText),
      output: Output.object({ schema: ExtractedBillSchema, name: "bill" }),
      maxOutputTokens: EXTRACTOR_MAX_OUTPUT_TOKENS,
      providerOptions: EXTRACTOR_PROVIDER_OPTIONS,
      telemetry: telemetryFor("extract-bill", { visitorBill: opts.visitorBill }),
    });
  } catch (error) {
    // The model answered, but not with a bill that fits the schema.
    if (NoObjectGeneratedError.isInstance(error)) return { extracted: null, usage: error.usage ?? null };
    throw error;
  }
  try {
    return { extracted: capExtraction(result.output), usage: result.usage };
  } catch (error) {
    // No final answer at all (e.g. the output was cut off before any text).
    if (NoOutputGeneratedError.isInstance(error)) return { extracted: null, usage: result.usage };
    throw error;
  }
}

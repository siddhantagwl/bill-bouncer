/**
 * What a run cost: token usage from the AI SDK priced per model. OWNER: agent module.
 *
 * usd = (noCacheInput * input + cacheRead * cacheRead + cacheWrite * cacheWrite + output * output) / 1e6
 */
import type { LanguageModelUsage } from "ai";
import type { RunCost } from "@/lib/domain/types";
import { AGENT_MAX_OUTPUT_TOKENS, AGENT_MAX_STEPS } from "./agent";
import { EXTRACTOR_MAX_OUTPUT_TOKENS } from "./extractor";

export interface ModelPriceUsdPerMillionTokens {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
}

/** USD per 1M tokens. Only allowlisted models are ever called (see platform config). */
export const MODEL_PRICES_USD_PER_MILLION: Readonly<Record<string, ModelPriceUsdPerMillionTokens>> = {
  "gpt-6-luna": { input: 0.1, cacheRead: 0.01, cacheWrite: 0.125, output: 0.5 },
};

const PRICED_DEFAULT_MODEL_ID = "gpt-6-luna";

function priceForModel(modelId: string): ModelPriceUsdPerMillionTokens {
  return MODEL_PRICES_USD_PER_MILLION[modelId] ?? MODEL_PRICES_USD_PER_MILLION[PRICED_DEFAULT_MODEL_ID];
}

interface UsageTokenCounts {
  noCacheInput: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
}

/**
 * Splits one usage record into priced buckets. When the provider gives no input breakdown, the
 * uncached input is whatever is left of `inputTokens` after the cached reads and writes.
 */
function countUsageTokens(usage: LanguageModelUsage): UsageTokenCounts {
  const cacheRead = usage.inputTokenDetails?.cacheReadTokens ?? 0;
  const cacheWrite = usage.inputTokenDetails?.cacheWriteTokens ?? 0;
  const noCacheInput = usage.inputTokenDetails?.noCacheTokens ?? Math.max(0, (usage.inputTokens ?? 0) - cacheRead - cacheWrite);
  return { noCacheInput, cacheRead, cacheWrite, output: usage.outputTokens ?? 0 };
}

/** Total USD for every model call of one run. */
export function computeRunCostUsd(usages: LanguageModelUsage[], modelId: string = PRICED_DEFAULT_MODEL_ID): number {
  const price = priceForModel(modelId);
  let microUsd = 0;
  for (const usage of usages) {
    const t = countUsageTokens(usage);
    microUsd += t.noCacheInput * price.input + t.cacheRead * price.cacheRead + t.cacheWrite * price.cacheWrite + t.output * price.output;
  }
  return microUsd / 1e6;
}

/** The run's cost record. Offline runs never cost anything. */
export function summarizeRunCost(usages: LanguageModelUsage[], opts: { modelId: string; offline: boolean }): RunCost {
  let inputTokens = 0;
  let cachedInputTokens = 0;
  let outputTokens = 0;
  for (const usage of usages) {
    const t = countUsageTokens(usage);
    inputTokens += t.noCacheInput + t.cacheRead + t.cacheWrite;
    cachedInputTokens += t.cacheRead;
    outputTokens += t.output;
  }
  return {
    inputTokens,
    cachedInputTokens,
    outputTokens,
    usd: opts.offline ? 0 : computeRunCostUsd(usages, opts.modelId),
  };
}

/**
 * A generous upper bound on the input one model call of a run reads, in tokens: the extractor
 * reads at most 8,000 characters of bill text plus its instructions, and each agent step reads
 * the capped brief plus the capped tool results so far.
 */
export const MAX_INPUT_TOKENS_PER_MODEL_CALL = 16_000;

/**
 * The most one live run can cost: one extractor call and AGENT_MAX_STEPS agent steps, each with
 * MAX_INPUT_TOKENS_PER_MODEL_CALL uncached input tokens and its output-token cap. The check route
 * reserves this much of the daily budget before a live run and settles to the real cost after.
 */
export function estimateWorstCaseRunUsd(modelId: string = PRICED_DEFAULT_MODEL_ID): number {
  const price = priceForModel(modelId);
  const extractorMicroUsd = MAX_INPUT_TOKENS_PER_MODEL_CALL * price.input + EXTRACTOR_MAX_OUTPUT_TOKENS * price.output;
  const agentStepMicroUsd = MAX_INPUT_TOKENS_PER_MODEL_CALL * price.input + AGENT_MAX_OUTPUT_TOKENS * price.output;
  return (extractorMicroUsd + AGENT_MAX_STEPS * agentStepMicroUsd) / 1e6;
}

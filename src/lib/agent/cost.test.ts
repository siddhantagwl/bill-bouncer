import { describe, expect, it } from "vitest";
import type { LanguageModelUsage } from "ai";
import { computeRunCostUsd, summarizeRunCost } from "./cost";

function usage(input: number | undefined, details: Partial<LanguageModelUsage["inputTokenDetails"]>, output: number): LanguageModelUsage {
  return {
    inputTokens: input,
    inputTokenDetails: { noCacheTokens: undefined, cacheReadTokens: undefined, cacheWriteTokens: undefined, ...details },
    outputTokens: output,
    outputTokenDetails: { textTokens: undefined, reasoningTokens: undefined },
    totalTokens: undefined,
  };
}

describe("computeRunCostUsd", () => {
  it("prices uncached input, cache reads, cache writes and output for gpt-6-luna", () => {
    const usd = computeRunCostUsd([usage(4_000, { noCacheTokens: 1_000, cacheReadTokens: 2_000, cacheWriteTokens: 1_000 }, 500)]);
    // (1000*0.10 + 2000*0.01 + 1000*0.125 + 500*0.50) / 1e6
    expect(usd).toBeCloseTo(0.000495, 12);
  });

  it("falls back to inputTokens when the breakdown is missing", () => {
    expect(computeRunCostUsd([usage(10_000, {}, 0)])).toBeCloseTo(0.001, 12);
    expect(computeRunCostUsd([usage(10_000, { cacheReadTokens: 4_000 }, 0)])).toBeCloseTo((6_000 * 0.1 + 4_000 * 0.01) / 1e6, 12);
  });

  it("adds up several calls; offline runs are free", () => {
    const usages = [usage(1_000, {}, 100), usage(2_000, {}, 200)];
    expect(computeRunCostUsd(usages)).toBeCloseTo((3_000 * 0.1 + 300 * 0.5) / 1e6, 12);
    expect(summarizeRunCost(usages, { modelId: "gpt-6-luna", offline: false })).toMatchObject({ inputTokens: 3_000, cachedInputTokens: 0, outputTokens: 300 });
    expect(summarizeRunCost(usages, { modelId: "gpt-6-luna", offline: true }).usd).toBe(0);
  });
});

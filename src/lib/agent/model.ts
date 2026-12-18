/**
 * The live model (OpenAI Responses API) and the settings every call shares. OWNER: agent module.
 * Offline runs never touch this file's model; they use the scripted models in offline-model.ts.
 */
import { openai } from "@ai-sdk/openai";
import type { LanguageModel } from "ai";

/** Agent calls: low reasoning effort, nothing stored at OpenAI, one tool call at a time. */
export const AGENT_PROVIDER_OPTIONS = {
  openai: { reasoningEffort: "low", store: false, parallelToolCalls: false },
} as const;

/** The extractor has no tools, so it gets no tool-call option. */
export const EXTRACTOR_PROVIDER_OPTIONS = {
  openai: { reasoningEffort: "low", store: false },
} as const;

export const OFFLINE_MODEL_LABEL = "offline:scripted";

/** The real model, e.g. openai('gpt-6-luna'). Only called with an allowlisted model id. */
export function createLiveLanguageModel(modelId: string): LanguageModel {
  return openai(modelId);
}

/** 'openai:gpt-6-luna' or 'offline:scripted', as stored on the run. */
export function describeRunModel(opts: { offline: boolean; modelId: string }): string {
  return opts.offline ? OFFLINE_MODEL_LABEL : `openai:${opts.modelId}`;
}

/**
 * Telemetry settings for AI SDK calls (exported to Langfuse via OpenTelemetry when configured).
 * OWNER: platform module.
 *
 * Registration happens once at server start in src/instrumentation.ts (Node.js runtime only):
 * a NodeTracerProvider with a LangfuseSpanProcessor, plus the Langfuse AI SDK integration.
 * The span processor is remembered here so route handlers can flush it from next/server after().
 */
import { getConfig } from "./config";

export interface CallTelemetry {
  isEnabled: boolean;
  /** Always false for the extractor (it reads raw, hostile bill text) and for visitor bills. */
  recordInputs: boolean;
  recordOutputs: boolean;
  functionId: string;
}

export function telemetryFor(
  fn: "extract-bill" | "ap-agent",
  opts: { visitorBill: boolean },
): CallTelemetry {
  return {
    isEnabled: getConfig().langfuseConfigured,
    // The extractor's input is the bill text itself; visitor bills stay out of traces entirely.
    recordInputs: fn !== "extract-bill" && !opts.visitorBill,
    recordOutputs: !opts.visitorBill,
    functionId: fn,
  };
}

/** The part of LangfuseSpanProcessor this module needs. */
export interface FlushableSpanProcessor {
  forceFlush(): Promise<void>;
}

/**
 * Kept on globalThis: Next loads instrumentation.ts and each route handler as separate bundles,
 * so a plain module variable set during register() wouldn't be visible to the routes.
 */
const globalForTelemetry = globalThis as typeof globalThis & {
  __billBouncerSpanProcessor?: FlushableSpanProcessor;
};

/** Called once by register() in src/instrumentation.ts after the tracer provider is registered. */
export function rememberLangfuseSpanProcessor(spanProcessor: FlushableSpanProcessor): void {
  globalForTelemetry.__billBouncerSpanProcessor = spanProcessor;
}

/** True once register() has set up Langfuse tracing in this process (guards against double registration). */
export function isLangfuseTracingRegistered(): boolean {
  return globalForTelemetry.__billBouncerSpanProcessor !== undefined;
}

/** Flush pending spans (call from next/server after()). No-op when Langfuse isn't configured. */
export async function flushTelemetry(): Promise<void> {
  const spanProcessor = globalForTelemetry.__billBouncerSpanProcessor;
  if (!spanProcessor) return;
  await spanProcessor.forceFlush();
}

/** Forgets the remembered span processor (tests only). */
export function forgetLangfuseSpanProcessorForTests(): void {
  globalForTelemetry.__billBouncerSpanProcessor = undefined;
}

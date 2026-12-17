/**
 * Telemetry settings for AI SDK calls (exported to Langfuse via OpenTelemetry when configured).
 * OWNER: platform module.
 */
export interface CallTelemetry {
  isEnabled: boolean;
  /** Always false for the extractor (it reads raw, hostile bill text) and for visitor bills. */
  recordInputs: boolean;
  recordOutputs: boolean;
  functionId: string;
}

export function telemetryFor(
  _fn: "extract-bill" | "ap-agent",
  _opts: { visitorBill: boolean },
): CallTelemetry {
  throw new Error("not implemented: platform.telemetryFor");
}

/** Flush pending spans (call from next/server after()). No-op when Langfuse isn't configured. */
export async function flushTelemetry(): Promise<void> {
  throw new Error("not implemented: platform.flushTelemetry");
}

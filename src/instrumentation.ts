/**
 * Next.js server instrumentation: runs once when a server instance starts. OWNER: platform module.
 *
 * When Langfuse keys are configured, AI SDK calls are traced to Langfuse: a NodeTracerProvider with
 * a LangfuseSpanProcessor, plus `registerTelemetry(new LangfuseVercelAiSdkIntegration())`. What each
 * call records is decided per call by `telemetryFor()` (the extractor never records its input;
 * visitor bills record neither input nor output).
 *
 * The OpenTelemetry/Langfuse packages are Node-only, so they are imported dynamically inside the
 * nodejs branch (the documented Next pattern): the edge runtime never loads them, and route
 * bundles don't carry them.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { getLangfuseCredentials } = await import("./lib/platform/config");
  const langfuse = getLangfuseCredentials();
  if (!langfuse) return;

  const telemetry = await import("./lib/platform/telemetry");
  if (telemetry.isLangfuseTracingRegistered()) return;

  const [{ NodeTracerProvider }, { LangfuseSpanProcessor }, { LangfuseVercelAiSdkIntegration }, { registerTelemetry }] =
    await Promise.all([
      import("@opentelemetry/sdk-trace-node"),
      import("@langfuse/otel"),
      import("@langfuse/vercel-ai-sdk"),
      import("ai"),
    ]);

  const spanProcessor = new LangfuseSpanProcessor({
    publicKey: langfuse.publicKey,
    secretKey: langfuse.secretKey,
    baseUrl: langfuse.baseUrl,
    // Serverless functions can be frozen right after responding: export each span as it ends,
    // and route handlers also flush from after() via flushTelemetry().
    exportMode: "immediate",
  });
  const tracerProvider = new NodeTracerProvider({ spanProcessors: [spanProcessor] });
  tracerProvider.register();
  registerTelemetry(new LangfuseVercelAiSdkIntegration());
  telemetry.rememberLangfuseSpanProcessor(spanProcessor);
}

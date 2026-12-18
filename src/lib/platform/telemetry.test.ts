/**
 * telemetryFor() settings, and src/instrumentation.ts register() with the OpenTelemetry/Langfuse
 * packages mocked (nothing is exported anywhere).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { register } from "@/instrumentation";
import { resetConfigCache } from "./config";
import {
  flushTelemetry,
  forgetLangfuseSpanProcessorForTests,
  isLangfuseTracingRegistered,
  rememberLangfuseSpanProcessor,
  telemetryFor,
} from "./telemetry";

const recorded = vi.hoisted(() => ({
  spanProcessors: [] as { params: unknown; forceFlush: () => Promise<void> }[],
  tracerProviders: [] as { config: unknown; registered: boolean }[],
  integrations: [] as unknown[],
  registeredTelemetry: [] as unknown[][],
}));

vi.mock("@langfuse/otel", () => ({
  LangfuseSpanProcessor: class {
    readonly params: unknown;
    readonly forceFlush = vi.fn(async () => undefined);
    constructor(params: unknown) {
      this.params = params;
      recorded.spanProcessors.push(this);
    }
  },
}));

vi.mock("@opentelemetry/sdk-trace-node", () => ({
  NodeTracerProvider: class {
    readonly config: unknown;
    registered = false;
    constructor(config: unknown) {
      this.config = config;
      recorded.tracerProviders.push(this);
    }
    register(): void {
      this.registered = true;
    }
  },
}));

vi.mock("@langfuse/vercel-ai-sdk", () => ({
  LangfuseVercelAiSdkIntegration: class {
    constructor() {
      recorded.integrations.push(this);
    }
  },
}));

vi.mock("ai", () => ({
  registerTelemetry: (...integrations: unknown[]) => {
    recorded.registeredTelemetry.push(integrations);
  },
}));

function configureLangfuseForDevelopment(): void {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("SESSION_SECRET", "s".repeat(32));
  vi.stubEnv("SIGNING_SECRET", "k".repeat(32));
  vi.stubEnv("LANGFUSE_PUBLIC_KEY", "pk-lf-test");
  vi.stubEnv("LANGFUSE_SECRET_KEY", "sk-lf-test");
  resetConfigCache();
}

beforeEach(() => {
  recorded.spanProcessors.length = 0;
  recorded.tracerProviders.length = 0;
  recorded.integrations.length = 0;
  recorded.registeredTelemetry.length = 0;
  forgetLangfuseSpanProcessorForTests();
  resetConfigCache();
});

afterEach(() => {
  vi.unstubAllEnvs();
  forgetLangfuseSpanProcessorForTests();
  resetConfigCache();
});

describe("telemetryFor", () => {
  it("is off under tests (no Langfuse) and never records the extractor's input", () => {
    expect(telemetryFor("extract-bill", { visitorBill: false })).toEqual({
      isEnabled: false,
      recordInputs: false,
      recordOutputs: true,
      functionId: "extract-bill",
    });
  });

  it("records the agent's inputs and outputs for seeded bills", () => {
    expect(telemetryFor("ap-agent", { visitorBill: false })).toMatchObject({
      recordInputs: true,
      recordOutputs: true,
      functionId: "ap-agent",
    });
  });

  it("records neither inputs nor outputs for visitor bills", () => {
    for (const fn of ["extract-bill", "ap-agent"] as const) {
      expect(telemetryFor(fn, { visitorBill: true })).toMatchObject({ recordInputs: false, recordOutputs: false });
    }
  });

  it("is enabled exactly when Langfuse is configured", () => {
    configureLangfuseForDevelopment();
    expect(telemetryFor("ap-agent", { visitorBill: false }).isEnabled).toBe(true);
    expect(telemetryFor("extract-bill", { visitorBill: true })).toEqual({
      isEnabled: true,
      recordInputs: false,
      recordOutputs: false,
      functionId: "extract-bill",
    });
  });
});

describe("register() in src/instrumentation.ts", () => {
  it("does nothing outside the Node.js runtime", async () => {
    configureLangfuseForDevelopment();
    vi.stubEnv("NEXT_RUNTIME", "edge");
    await register();
    expect(recorded.spanProcessors).toEqual([]);
    expect(isLangfuseTracingRegistered()).toBe(false);
  });

  it("does nothing when Langfuse isn't configured", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    await register();
    expect(recorded.spanProcessors).toEqual([]);
    expect(recorded.registeredTelemetry).toEqual([]);
  });

  it("registers a tracer provider with the Langfuse span processor and the AI SDK integration", async () => {
    configureLangfuseForDevelopment();
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    await register();

    expect(recorded.spanProcessors).toHaveLength(1);
    const [spanProcessor] = recorded.spanProcessors;
    expect(spanProcessor.params).toEqual({
      publicKey: "pk-lf-test",
      secretKey: "sk-lf-test",
      baseUrl: undefined,
      exportMode: "immediate",
    });
    expect(recorded.tracerProviders).toHaveLength(1);
    expect(recorded.tracerProviders[0].config).toEqual({ spanProcessors: [spanProcessor] });
    expect(recorded.tracerProviders[0].registered).toBe(true);
    expect(recorded.registeredTelemetry).toEqual([[recorded.integrations[0]]]);

    await flushTelemetry();
    expect(spanProcessor.forceFlush).toHaveBeenCalledTimes(1);
  });

  it("registers only once per process", async () => {
    configureLangfuseForDevelopment();
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    await register();
    await register();
    expect(recorded.spanProcessors).toHaveLength(1);
    expect(recorded.registeredTelemetry).toHaveLength(1);
  });
});

describe("flushTelemetry", () => {
  it("is a no-op when nothing was registered", async () => {
    await expect(flushTelemetry()).resolves.toBeUndefined();
  });

  it("flushes the remembered span processor", async () => {
    const forceFlush = vi.fn(async () => undefined);
    rememberLangfuseSpanProcessor({ forceFlush });
    await flushTelemetry();
    expect(forceFlush).toHaveBeenCalledTimes(1);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ALLOWED_MODEL_IDS,
  ConfigError,
  DEFAULT_MODEL_ID,
  getConfig,
  getLangfuseCredentials,
  getRedisCredentials,
  parsePlatformSettings,
  resetConfigCache,
} from "./config";

const SESSION_SECRET = "s".repeat(32);
const SIGNING_SECRET = "k".repeat(48);
const PRODUCTION_SECRETS = { SESSION_SECRET, SIGNING_SECRET };

let warnSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  resetConfigCache();
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetConfigCache();
});

describe("production secrets", () => {
  it("requires both secrets in production and names them", () => {
    expect(() => parsePlatformSettings({ NODE_ENV: "production" })).toThrow(
      /SESSION_SECRET and SIGNING_SECRET are required in production/,
    );
  });

  it("names the single missing secret", () => {
    expect(() => parsePlatformSettings({ NODE_ENV: "production", SESSION_SECRET })).toThrow(
      /^SIGNING_SECRET is required in production/,
    );
    expect(() => parsePlatformSettings({ NODE_ENV: "production", SIGNING_SECRET })).toThrow(
      /^SESSION_SECRET is required in production/,
    );
  });

  it("requires them on Vercel too", () => {
    expect(() => parsePlatformSettings({ NODE_ENV: "production", VERCEL: "1" })).toThrow(ConfigError);
  });

  it("treats a blank secret as missing", () => {
    expect(() => parsePlatformSettings({ NODE_ENV: "production", SESSION_SECRET: "   ", SIGNING_SECRET })).toThrow(
      /SESSION_SECRET is required in production/,
    );
  });

  it("rejects a secret shorter than 32 characters, naming the variable", () => {
    expect(() =>
      parsePlatformSettings({ NODE_ENV: "production", SESSION_SECRET: "too-short", SIGNING_SECRET }),
    ).toThrow("Invalid environment variable SESSION_SECRET: must be at least 32 characters long.");
  });

  it("uses the configured secrets", () => {
    const { app } = parsePlatformSettings({ NODE_ENV: "production", ...PRODUCTION_SECRETS });
    expect(app.isProduction).toBe(true);
    expect(app.sessionSecret).toBe(SESSION_SECRET);
    expect(app.signingSecret).toBe(SIGNING_SECRET);
  });
});

describe("development secrets", () => {
  it("generates random per-process secrets that survive re-parsing, and warns once", () => {
    const first = parsePlatformSettings({ NODE_ENV: "development" }).app;
    const second = parsePlatformSettings({ NODE_ENV: "development" }).app;

    expect(first.isProduction).toBe(false);
    expect(first.sessionSecret.length).toBeGreaterThanOrEqual(32);
    expect(first.signingSecret.length).toBeGreaterThanOrEqual(32);
    expect(first.sessionSecret).not.toBe(first.signingSecret);
    expect(second.sessionSecret).toBe(first.sessionSecret);
    expect(second.signingSecret).toBe(first.signingSecret);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(String(warnSpy.mock.calls[0]?.[0])).toContain("SESSION_SECRET and SIGNING_SECRET not set");
  });

  it("uses configured secrets outside production and doesn't warn", () => {
    const { app } = parsePlatformSettings({ NODE_ENV: "development", ...PRODUCTION_SECRETS });
    expect(app.sessionSecret).toBe(SESSION_SECRET);
    expect(app.signingSecret).toBe(SIGNING_SECRET);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("doesn't warn under tests", () => {
    parsePlatformSettings({ NODE_ENV: "test" });
    expect(warnSpy).not.toHaveBeenCalled();
  });
});

describe("offline detection", () => {
  const withKey = { NODE_ENV: "development", OPENAI_API_KEY: "sk-test-not-real", ...PRODUCTION_SECRETS };

  it("is offline without OPENAI_API_KEY", () => {
    expect(parsePlatformSettings({ NODE_ENV: "development" }).app.offline).toBe(true);
    expect(parsePlatformSettings({ ...withKey, OPENAI_API_KEY: "  " }).app.offline).toBe(true);
  });

  it("is live with a key and MODEL_PROVIDER unset or openai", () => {
    expect(parsePlatformSettings(withKey).app.offline).toBe(false);
    expect(parsePlatformSettings({ ...withKey, MODEL_PROVIDER: "openai" }).app.offline).toBe(false);
  });

  it("is offline with MODEL_PROVIDER=offline even with a key", () => {
    expect(parsePlatformSettings({ ...withKey, MODEL_PROVIDER: "offline" }).app.offline).toBe(true);
  });

  it("is always offline under tests", () => {
    expect(parsePlatformSettings({ ...withKey, NODE_ENV: "test" }).app.offline).toBe(true);
  });

  it("rejects an unknown MODEL_PROVIDER", () => {
    expect(() => parsePlatformSettings({ ...withKey, MODEL_PROVIDER: "anthropic" })).toThrow(
      'Invalid environment variable MODEL_PROVIDER: must be "openai" or "offline".',
    );
  });
});

describe("model allowlist", () => {
  it("defaults to gpt-6-luna and only allows gpt-6-luna", () => {
    expect(DEFAULT_MODEL_ID).toBe("gpt-6-luna");
    expect(ALLOWED_MODEL_IDS).toEqual(["gpt-6-luna"]);
    expect(parsePlatformSettings({ NODE_ENV: "test" }).app.modelId).toBe("gpt-6-luna");
    expect(parsePlatformSettings({ NODE_ENV: "test", MODEL_ID: "gpt-6-luna" }).app.modelId).toBe("gpt-6-luna");
  });

  it("rejects any other model with a clear error", () => {
    expect(() => parsePlatformSettings({ NODE_ENV: "test", MODEL_ID: "gpt-4o" })).toThrow(
      'Invalid environment variable MODEL_ID: "gpt-4o" is not an allowed model. Allowed: gpt-6-luna.',
    );
  });
});

describe("budget settings", () => {
  it("defaults to a $1.00 cap and replay at 70%", () => {
    const { app } = parsePlatformSettings({ NODE_ENV: "test" });
    expect(app.dailyBudgetUsd).toBe(1);
    expect(app.replayAtFraction).toBe(0.7);
  });

  it("reads numbers from the environment", () => {
    const { app } = parsePlatformSettings({ NODE_ENV: "test", DAILY_BUDGET_USD: "2.50", REPLAY_AT_FRACTION: "0.5" });
    expect(app.dailyBudgetUsd).toBe(2.5);
    expect(app.replayAtFraction).toBe(0.5);
  });

  it("rejects values that aren't sensible", () => {
    expect(() => parsePlatformSettings({ NODE_ENV: "test", DAILY_BUDGET_USD: "one dollar" })).toThrow(
      /DAILY_BUDGET_USD: must be a dollar amount/,
    );
    expect(() => parsePlatformSettings({ NODE_ENV: "test", DAILY_BUDGET_USD: "-1" })).toThrow(
      /DAILY_BUDGET_USD: can't be negative/,
    );
    expect(() => parsePlatformSettings({ NODE_ENV: "test", REPLAY_AT_FRACTION: "1.5" })).toThrow(
      /REPLAY_AT_FRACTION: must be a number from 0 to 1/,
    );
  });
});

describe("Redis and Langfuse detection", () => {
  const dev = { NODE_ENV: "development", ...PRODUCTION_SECRETS };
  const upstash = { UPSTASH_REDIS_REST_URL: "https://eu1-demo.upstash.io", UPSTASH_REDIS_REST_TOKEN: "upstash-token" };
  const vercelKv = { KV_REST_API_URL: "https://kv-demo.upstash.io", KV_REST_API_TOKEN: "kv-token" };

  it("uses the Upstash pair, else the Vercel KV pair", () => {
    expect(parsePlatformSettings({ ...dev, ...upstash }).redis).toEqual({
      url: "https://eu1-demo.upstash.io",
      token: "upstash-token",
      source: "UPSTASH_REDIS_REST",
    });
    expect(parsePlatformSettings({ ...dev, ...vercelKv }).redis).toEqual({
      url: "https://kv-demo.upstash.io",
      token: "kv-token",
      source: "KV_REST_API",
    });
    expect(parsePlatformSettings({ ...dev, ...upstash, ...vercelKv }).redis?.source).toBe("UPSTASH_REDIS_REST");
    expect(parsePlatformSettings({ ...dev, ...upstash }).app.redisConfigured).toBe(true);
    expect(parsePlatformSettings(dev).app.redisConfigured).toBe(false);
  });

  it("rejects half a pair, naming both variables", () => {
    expect(() => parsePlatformSettings({ ...dev, UPSTASH_REDIS_REST_URL: "https://eu1-demo.upstash.io" })).toThrow(
      "UPSTASH_REDIS_REST_URL is set but UPSTASH_REDIS_REST_TOKEN is missing. Set both, or neither.",
    );
    expect(() => parsePlatformSettings({ ...dev, LANGFUSE_SECRET_KEY: "sk-lf-test" })).toThrow(
      "LANGFUSE_SECRET_KEY is set but LANGFUSE_PUBLIC_KEY is missing. Set both, or neither.",
    );
  });

  it("rejects a Redis URL that isn't http(s)", () => {
    expect(() => parsePlatformSettings({ ...dev, ...upstash, UPSTASH_REDIS_REST_URL: "redis://localhost:6379" })).toThrow(
      "Invalid environment variable UPSTASH_REDIS_REST_URL: must be an http(s) URL.",
    );
  });

  it("detects Langfuse from both keys, with an optional base URL", () => {
    const settings = parsePlatformSettings({
      ...dev,
      LANGFUSE_PUBLIC_KEY: "pk-lf-test",
      LANGFUSE_SECRET_KEY: "sk-lf-test",
      LANGFUSE_BASE_URL: "https://us.cloud.langfuse.com",
    });
    expect(settings.app.langfuseConfigured).toBe(true);
    expect(settings.langfuse).toEqual({
      publicKey: "pk-lf-test",
      secretKey: "sk-lf-test",
      baseUrl: "https://us.cloud.langfuse.com",
    });
    expect(parsePlatformSettings(dev).app.langfuseConfigured).toBe(false);
  });

  it("switches off every network-backed service under tests", () => {
    const settings = parsePlatformSettings({
      NODE_ENV: "test",
      ...upstash,
      LANGFUSE_PUBLIC_KEY: "pk-lf-test",
      LANGFUSE_SECRET_KEY: "sk-lf-test",
    });
    expect(settings.redis).toBeNull();
    expect(settings.langfuse).toBeNull();
    expect(settings.app.redisConfigured).toBe(false);
    expect(settings.app.langfuseConfigured).toBe(false);
  });

  it("refuses to make live model calls in production without Redis: budget and limits would be per instance (WEBSEC-3)", () => {
    expect(() => parsePlatformSettings({ NODE_ENV: "production", OPENAI_API_KEY: "sk-test", ...PRODUCTION_SECRETS })).toThrow(ConfigError);
    expect(() => parsePlatformSettings({ NODE_ENV: "production", OPENAI_API_KEY: "sk-test", ...PRODUCTION_SECRETS })).toThrow(
      /UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN \(or KV_REST_API_URL and KV_REST_API_TOKEN\)/,
    );
    // Offline in production is fine without Redis (no money at stake), and so is live with Redis.
    expect(parsePlatformSettings({ NODE_ENV: "production", OPENAI_API_KEY: "sk-test", MODEL_PROVIDER: "offline", ...PRODUCTION_SECRETS }).app.offline).toBe(true);
    const withRedis = parsePlatformSettings({
      NODE_ENV: "production",
      OPENAI_API_KEY: "sk-test",
      UPSTASH_REDIS_REST_URL: "https://redis.example",
      UPSTASH_REDIS_REST_TOKEN: "token",
      ...PRODUCTION_SECRETS,
    });
    expect(withRedis.app).toMatchObject({ offline: false, redisConfigured: true });
  });

  it("warns once when production runs without Redis", () => {
    parsePlatformSettings({ NODE_ENV: "production", ...PRODUCTION_SECRETS });
    parsePlatformSettings({ NODE_ENV: "production", ...PRODUCTION_SECRETS });
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(String(warnSpy.mock.calls[0]?.[0])).toContain("No Redis configured");
  });
});

describe("getConfig()", () => {
  it("parses process.env once and memoizes the result", () => {
    const first = getConfig();
    expect(getConfig()).toBe(first);
    expect(first.offline).toBe(true);
    expect(first.redisConfigured).toBe(false);
    expect(first.isProduction).toBe(false);
    expect(getRedisCredentials()).toBeNull();
  });

  it("reports invalid configuration from process.env", () => {
    vi.stubEnv("MODEL_ID", "gpt-4o");
    expect(() => getConfig()).toThrow(ConfigError);
  });

  it("reads Langfuse keys even when the rest of the configuration is invalid", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SESSION_SECRET", "");
    vi.stubEnv("SIGNING_SECRET", "");
    vi.stubEnv("LANGFUSE_PUBLIC_KEY", "pk-lf-test");
    vi.stubEnv("LANGFUSE_SECRET_KEY", "sk-lf-test");
    expect(() => getConfig()).toThrow(/required in production/);
    expect(getLangfuseCredentials()).toEqual({ publicKey: "pk-lf-test", secretKey: "sk-lf-test", baseUrl: undefined });
  });
});

/**
 * Environment configuration. OWNER: platform module.
 *
 * The environment is parsed once with zod and memoized (`getConfig()`). Rules:
 * - Offline (scripted extractor + agent, $0) when OPENAI_API_KEY is missing, MODEL_PROVIDER=offline,
 *   or the code runs under tests (NODE_ENV=test).
 * - MODEL_ID must be one of ALLOWED_MODEL_IDS (default 'gpt-6-luna').
 * - Production (NODE_ENV=production, which includes Vercel): SESSION_SECRET and SIGNING_SECRET are
 *   required and must be at least 32 characters. Elsewhere a missing secret is replaced by a random
 *   per-process secret, kept on globalThis so `next dev` hot reloads don't invalidate cookies and
 *   payment cards; a warning is printed once.
 * - Redis: UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN, else KV_REST_API_URL + KV_REST_API_TOKEN.
 *   Production with live model calls REQUIRES Redis: without it the daily budget, rate limits and
 *   sessions would live in each server instance's memory (reset on every cold start), so the caps
 *   would stop meaning anything. Production offline (no money at stake) only warns.
 * - Langfuse: LANGFUSE_PUBLIC_KEY + LANGFUSE_SECRET_KEY (LANGFUSE_BASE_URL optional).
 * - Client address for rate limits (`clientIpTrust`): on Vercel (VERCEL=1) the address Vercel's edge
 *   sets; elsewhere TRUSTED_PROXY_HOPS (how many proxies you run in front of the app) picks the
 *   x-forwarded-for entry the outermost one added; with neither, request headers aren't trusted.
 * - Under NODE_ENV=test nothing network-backed is switched on (offline model, in-memory store,
 *   no Langfuse), so a test can never reach a real service even if the shell has credentials.
 *
 * Server-only (node:crypto).
 */
import { randomBytes } from "node:crypto";
import { z } from "zod";

export interface AppConfig {
  /** True when OPENAI_API_KEY is missing or MODEL_PROVIDER=offline: extractor + agent run scripted, $0. */
  offline: boolean;
  /** OpenAI model id for all public traffic. Default 'gpt-6-luna'. Must be in the allowlist. */
  modelId: string;
  /** App-level daily spend cap in USD (primary control). Default 1.00. */
  dailyBudgetUsd: number;
  /** Fraction of the daily cap after which seeded bills replay their latest live run. Default 0.7. */
  replayAtFraction: number;
  /** Secret for signing the session cookie. Required in production. */
  sessionSecret: string;
  /** Secret for HMAC-binding payment cards to what the owner saw. Required in production. */
  signingSecret: string;
  /** UPSTASH_REDIS_REST_URL/TOKEN (or KV_REST_API_URL/TOKEN) present. Otherwise an in-memory store is used. */
  redisConfigured: boolean;
  /** LANGFUSE_PUBLIC_KEY + LANGFUSE_SECRET_KEY present. */
  langfuseConfigured: boolean;
  isProduction: boolean;
  /** Which request header (if any) can be trusted to name the client, for rate limits. */
  clientIpTrust: ClientIpTrust;
}

/**
 * - 'vercel': Vercel's edge overwrites x-real-ip / x-forwarded-for with the client's address.
 * - 'proxies': `hops` proxies you run each append to x-forwarded-for; the entry `hops` from the
 *   right is the address the outermost one saw. Everything left of it was written by the client.
 * - 'none': no proxy is known, so every such header could be the client's own invention.
 */
export type ClientIpTrust = { kind: "vercel" } | { kind: "proxies"; hops: number } | { kind: "none" };

/** Models allowed for public traffic. Anything else in MODEL_ID is rejected at startup. */
export const ALLOWED_MODEL_IDS = ["gpt-6-luna"] as const;
export const DEFAULT_MODEL_ID = "gpt-6-luna";
export const DEFAULT_DAILY_BUDGET_USD = 1;
export const DEFAULT_REPLAY_AT_FRACTION = 0.7;
export const MIN_SECRET_LENGTH = 32;

export interface RedisCredentials {
  url: string;
  token: string;
  /** Which pair of variables the credentials came from. */
  source: "UPSTASH_REDIS_REST" | "KV_REST_API";
}

export interface LangfuseCredentials {
  publicKey: string;
  secretKey: string;
  /** LANGFUSE_BASE_URL; undefined means Langfuse's default (cloud.langfuse.com). */
  baseUrl: string | undefined;
}

/** Everything the platform module reads from the environment. */
export interface PlatformSettings {
  app: AppConfig;
  redis: RedisCredentials | null;
  langfuse: LangfuseCredentials | null;
}

/** A process.env-like object. */
export type EnvSource = Readonly<Record<string, string | undefined>>;

/** Thrown for a missing or invalid environment variable. The message names the variable. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

/** Messages are appended to "Invalid environment variable NAME: ". */
const secretSchema = z
  .string()
  .min(MIN_SECRET_LENGTH, { error: `must be at least ${MIN_SECRET_LENGTH} characters long.` })
  .optional();

const httpUrlSchema = z.httpUrl({ error: "must be an http(s) URL." }).optional();

const LangfuseEnvSchema = z.object({
  NODE_ENV: z.string().optional(),
  LANGFUSE_PUBLIC_KEY: z.string().optional(),
  LANGFUSE_SECRET_KEY: z.string().optional(),
  LANGFUSE_BASE_URL: httpUrlSchema,
});

const EnvSchema = LangfuseEnvSchema.extend({
  OPENAI_API_KEY: z.string().optional(),
  MODEL_PROVIDER: z.enum(["openai", "offline"], { error: 'must be "openai" or "offline".' }).optional(),
  MODEL_ID: z
    .enum(ALLOWED_MODEL_IDS, {
      error: (issue) => `"${String(issue.input)}" is not an allowed model. Allowed: ${ALLOWED_MODEL_IDS.join(", ")}.`,
    })
    .default(DEFAULT_MODEL_ID),
  DAILY_BUDGET_USD: z.coerce
    .number({ error: "must be a dollar amount, for example 1.00." })
    .min(0, { error: "can't be negative." })
    .default(DEFAULT_DAILY_BUDGET_USD),
  REPLAY_AT_FRACTION: z.coerce
    .number({ error: "must be a number from 0 to 1, for example 0.7." })
    .min(0, { error: "must be a number from 0 to 1, for example 0.7." })
    .max(1, { error: "must be a number from 0 to 1, for example 0.7." })
    .default(DEFAULT_REPLAY_AT_FRACTION),
  SESSION_SECRET: secretSchema,
  SIGNING_SECRET: secretSchema,
  UPSTASH_REDIS_REST_URL: httpUrlSchema,
  UPSTASH_REDIS_REST_TOKEN: z.string().optional(),
  KV_REST_API_URL: httpUrlSchema,
  KV_REST_API_TOKEN: z.string().optional(),
  VERCEL: z.string().optional(),
  TRUSTED_PROXY_HOPS: z.coerce
    .number({ error: "must be a whole number of proxies, for example 1." })
    .int({ error: "must be a whole number of proxies, for example 1." })
    .min(0, { error: "can't be negative." })
    .max(10, { error: "must be at most 10." })
    .default(0),
});

type ParsedEnv = z.output<typeof EnvSchema>;
type ParsedLangfuseEnv = z.output<typeof LangfuseEnvSchema>;

/**
 * Picks the variables a schema knows about, trimmed, with blank values treated as unset
 * (a `KEY=` line in an .env file means "not configured", not "configured as empty").
 */
function readKnownEnvVars(env: EnvSource, names: readonly string[]): Record<string, string | undefined> {
  const values: Record<string, string | undefined> = {};
  for (const name of names) {
    const trimmed = env[name]?.trim();
    values[name] = trimmed === undefined || trimmed === "" ? undefined : trimmed;
  }
  return values;
}

function parseEnvWithSchema<Schema extends z.ZodObject>(schema: Schema, env: EnvSource): z.output<Schema> {
  const result = schema.safeParse(readKnownEnvVars(env, Object.keys(schema.shape)));
  if (result.success) return result.data;
  const problems = result.error.issues.map(
    (issue) => `Invalid environment variable ${String(issue.path[0] ?? "(unknown)")}: ${issue.message}`,
  );
  throw new ConfigError(problems.join("\n"));
}

// ---------------------------------------------------------------------------
// Derived settings
// ---------------------------------------------------------------------------

interface WarningRegistry {
  shown: Set<string>;
}

interface AppSecrets {
  sessionSecret: string;
  signingSecret: string;
}

const globalForConfig = globalThis as typeof globalThis & {
  __billBouncerDevSecrets?: AppSecrets;
  __billBouncerConfigWarnings?: WarningRegistry;
};

/** Random secrets for this process, created on first use and kept across dev hot reloads. */
function getPerProcessDevSecrets(): AppSecrets {
  globalForConfig.__billBouncerDevSecrets ??= {
    sessionSecret: randomBytes(32).toString("hex"),
    signingSecret: randomBytes(32).toString("hex"),
  };
  return globalForConfig.__billBouncerDevSecrets;
}

function warnOnceAboutConfig(warningId: string, message: string): void {
  globalForConfig.__billBouncerConfigWarnings ??= { shown: new Set() };
  const registry = globalForConfig.__billBouncerConfigWarnings;
  if (registry.shown.has(warningId)) return;
  registry.shown.add(warningId);
  console.warn(`[bill-bouncer] ${message}`);
}

function resolveSecrets(parsed: ParsedEnv, isProduction: boolean, isTest: boolean): AppSecrets {
  const { SESSION_SECRET: sessionSecret, SIGNING_SECRET: signingSecret } = parsed;
  const missing = [
    ...(sessionSecret === undefined ? ["SESSION_SECRET"] : []),
    ...(signingSecret === undefined ? ["SIGNING_SECRET"] : []),
  ];

  if (isProduction) {
    if (sessionSecret === undefined || signingSecret === undefined) {
      throw new ConfigError(
        `${missing.join(" and ")} ${missing.length === 1 ? "is" : "are"} required in production. ` +
          `Set ${missing.length === 1 ? "it" : "each"} to a random string of at least ${MIN_SECRET_LENGTH} characters ` +
          `(for example the output of: openssl rand -hex 32).`,
      );
    }
    return { sessionSecret, signingSecret };
  }

  if (missing.length > 0 && !isTest) {
    warnOnceAboutConfig(
      "generated-secrets",
      `${missing.join(" and ")} not set: using a random secret for this server process. ` +
        `Sessions and payment cards stop working when the server restarts.`,
    );
  }
  const devSecrets = getPerProcessDevSecrets();
  return {
    sessionSecret: sessionSecret ?? devSecrets.sessionSecret,
    signingSecret: signingSecret ?? devSecrets.signingSecret,
  };
}

/** Returns both values when both are set, null when neither is, and throws for half a pair. */
function readVariablePair(
  first: { name: string; value: string | undefined },
  second: { name: string; value: string | undefined },
): { first: string; second: string } | null {
  if (first.value !== undefined && second.value !== undefined) return { first: first.value, second: second.value };
  if (first.value === undefined && second.value === undefined) return null;
  const [setName, missingName] = first.value !== undefined ? [first.name, second.name] : [second.name, first.name];
  throw new ConfigError(`${setName} is set but ${missingName} is missing. Set both, or neither.`);
}

function pickRedisCredentials(parsed: ParsedEnv): RedisCredentials | null {
  const upstash = readVariablePair(
    { name: "UPSTASH_REDIS_REST_URL", value: parsed.UPSTASH_REDIS_REST_URL },
    { name: "UPSTASH_REDIS_REST_TOKEN", value: parsed.UPSTASH_REDIS_REST_TOKEN },
  );
  if (upstash) return { url: upstash.first, token: upstash.second, source: "UPSTASH_REDIS_REST" };
  const vercelKv = readVariablePair(
    { name: "KV_REST_API_URL", value: parsed.KV_REST_API_URL },
    { name: "KV_REST_API_TOKEN", value: parsed.KV_REST_API_TOKEN },
  );
  if (vercelKv) return { url: vercelKv.first, token: vercelKv.second, source: "KV_REST_API" };
  return null;
}

function pickLangfuseCredentials(parsed: ParsedLangfuseEnv): LangfuseCredentials | null {
  if (parsed.NODE_ENV === "test") return null;
  const keys = readVariablePair(
    { name: "LANGFUSE_PUBLIC_KEY", value: parsed.LANGFUSE_PUBLIC_KEY },
    { name: "LANGFUSE_SECRET_KEY", value: parsed.LANGFUSE_SECRET_KEY },
  );
  if (!keys) return null;
  return { publicKey: keys.first, secretKey: keys.second, baseUrl: parsed.LANGFUSE_BASE_URL };
}

/** Pure parse of an environment (apart from the per-process dev secrets and one-time warnings). */
export function parsePlatformSettings(env: EnvSource): PlatformSettings {
  const parsed = parseEnvWithSchema(EnvSchema, env);
  const isTest = parsed.NODE_ENV === "test";
  const isProduction = parsed.NODE_ENV === "production";

  const secrets = resolveSecrets(parsed, isProduction, isTest);
  const redis = isTest ? null : pickRedisCredentials(parsed);
  const langfuse = pickLangfuseCredentials(parsed);
  const offline = isTest || parsed.OPENAI_API_KEY === undefined || parsed.MODEL_PROVIDER === "offline";
  if (isProduction && !offline && !redis) {
    throw new ConfigError(
      "Live model calls in production need Redis for the shared daily budget, rate limits and sessions. " +
        "Set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN (or KV_REST_API_URL and KV_REST_API_TOKEN), " +
        "or set MODEL_PROVIDER=offline.",
    );
  }
  if (isProduction && !redis) {
    warnOnceAboutConfig(
      "no-redis-in-production",
      "No Redis configured (UPSTASH_REDIS_REST_URL/TOKEN or KV_REST_API_URL/TOKEN): sessions, limits and " +
        "the daily budget are kept in this server's memory only and are lost on restart.",
    );
  }

  return {
    app: {
      offline,
      modelId: parsed.MODEL_ID,
      dailyBudgetUsd: parsed.DAILY_BUDGET_USD,
      replayAtFraction: parsed.REPLAY_AT_FRACTION,
      sessionSecret: secrets.sessionSecret,
      signingSecret: secrets.signingSecret,
      redisConfigured: redis !== null,
      langfuseConfigured: langfuse !== null,
      isProduction,
      clientIpTrust: parsed.VERCEL === "1" ? { kind: "vercel" } : parsed.TRUSTED_PROXY_HOPS > 0 ? { kind: "proxies", hops: parsed.TRUSTED_PROXY_HOPS } : { kind: "none" },
    },
    redis,
    langfuse,
  };
}

// ---------------------------------------------------------------------------
// Memoized accessors
// ---------------------------------------------------------------------------

let cachedSettings: PlatformSettings | null = null;

function loadPlatformSettings(): PlatformSettings {
  cachedSettings ??= parsePlatformSettings(process.env);
  return cachedSettings;
}

export function getConfig(): AppConfig {
  return loadPlatformSettings().app;
}

/** Credentials for the Redis store and rate limits, or null to use in-memory storage. */
export function getRedisCredentials(): RedisCredentials | null {
  return loadPlatformSettings().redis;
}

/**
 * Langfuse keys, or null when tracing is off. Reads only the Langfuse variables, so server
 * instrumentation doesn't depend on the rest of the configuration being valid.
 */
export function getLangfuseCredentials(): LangfuseCredentials | null {
  return pickLangfuseCredentials(parseEnvWithSchema(LangfuseEnvSchema, process.env));
}

/**
 * Forgets the memoized configuration and which one-time warnings were shown (tests that change
 * process.env call this). The per-process dev secrets are kept on purpose.
 */
export function resetConfigCache(): void {
  cachedSettings = null;
  globalForConfig.__billBouncerConfigWarnings = undefined;
}

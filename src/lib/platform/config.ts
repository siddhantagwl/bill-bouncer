/**
 * Environment configuration. OWNER: platform module.
 */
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
}

export function getConfig(): AppConfig {
  throw new Error("not implemented: platform.getConfig");
}

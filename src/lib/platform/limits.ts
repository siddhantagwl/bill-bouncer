/**
 * Per-client rate limits. Upstash Ratelimit in production, in-memory sliding window locally.
 * OWNER: platform module.
 *
 * Defaults: run 40/day, custom 5/hour, sign 60/hour, call 30/hour.
 * With Redis configured, each kind uses an Upstash sliding window under the prefix 'bb:rl:<kind>'.
 * Without Redis, a sliding log in this process's memory (on globalThis, shared by all routes).
 */
import { Ratelimit, type Duration } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { getRedisCredentials, type RedisCredentials } from "./config";

export type LimitKind = "run" | "custom" | "sign" | "call";

export type LimitResult = { ok: true } | { ok: false; retryAfterSec: number };

export interface RateLimitRule {
  /** Requests allowed per window. */
  tokens: number;
  windowSec: number;
}

const HOUR_SEC = 60 * 60;
const DAY_SEC = 24 * HOUR_SEC;

export const RATE_LIMIT_RULES: Readonly<Record<LimitKind, RateLimitRule>> = {
  run: { tokens: 40, windowSec: DAY_SEC },
  custom: { tokens: 5, windowSec: HOUR_SEC },
  sign: { tokens: 60, windowSec: HOUR_SEC },
  call: { tokens: 30, windowSec: HOUR_SEC },
};

/** At most this many visitor-made bills can be active in one session (enforced by the bills route). */
export const MAX_ACTIVE_VISITOR_BILLS = 5;

/** Client keys longer than this are cut (a header can be arbitrarily long). */
const MAX_CLIENT_KEY_LENGTH = 100;

export function rateLimitPrefix(kind: LimitKind): string {
  return `bb:rl:${kind}`;
}

function secondsUntil(targetMs: number, nowMs: number): number {
  return Math.max(1, Math.ceil((targetMs - nowMs) / 1000));
}

// ---------------------------------------------------------------------------
// In-memory sliding window (local development, tests, production without Redis)
// ---------------------------------------------------------------------------

const MEMORY_SWEEP_EVERY_N_CHECKS = 1_000;

export class InMemorySlidingWindowLimiter {
  private readonly rules: Readonly<Record<LimitKind, RateLimitRule>>;
  private readonly now: () => number;
  /** Per kind: client key -> timestamps (ms) of accepted requests, oldest first. */
  private readonly hitsByKind = new Map<LimitKind, Map<string, number[]>>();
  private checksSinceSweep = 0;

  constructor(options: { rules?: Readonly<Record<LimitKind, RateLimitRule>>; now?: () => number } = {}) {
    this.rules = options.rules ?? RATE_LIMIT_RULES;
    this.now = options.now ?? Date.now;
  }

  /** Records the request if it fits in the window; otherwise says how long until it would. */
  tryConsume(kind: LimitKind, key: string): LimitResult {
    const rule = this.rules[kind];
    const nowMs = this.now();
    const windowMs = rule.windowSec * 1000;
    const hitsByKey = this.hitsFor(kind);
    const recentHits = (hitsByKey.get(key) ?? []).filter((hitMs) => hitMs > nowMs - windowMs);

    this.checksSinceSweep += 1;
    if (this.checksSinceSweep >= MEMORY_SWEEP_EVERY_N_CHECKS) this.sweepIdleKeys(nowMs);

    if (recentHits.length >= rule.tokens) {
      hitsByKey.set(key, recentHits);
      const oldestHitMs = recentHits[0] ?? nowMs;
      return { ok: false, retryAfterSec: secondsUntil(oldestHitMs + windowMs, nowMs) };
    }
    recentHits.push(nowMs);
    hitsByKey.set(key, recentHits);
    return { ok: true };
  }

  private hitsFor(kind: LimitKind): Map<string, number[]> {
    let hitsByKey = this.hitsByKind.get(kind);
    if (!hitsByKey) {
      hitsByKey = new Map();
      this.hitsByKind.set(kind, hitsByKey);
    }
    return hitsByKey;
  }

  /** Forgets clients with no request left inside their window, so memory stays bounded. */
  private sweepIdleKeys(nowMs: number): void {
    this.checksSinceSweep = 0;
    for (const [kind, hitsByKey] of this.hitsByKind) {
      const windowMs = this.rules[kind].windowSec * 1000;
      for (const [key, hits] of hitsByKey) {
        const lastHitMs = hits[hits.length - 1];
        if (lastHitMs === undefined || lastHitMs <= nowMs - windowMs) hitsByKey.delete(key);
      }
    }
  }
}

const globalForLimits = globalThis as typeof globalThis & {
  __billBouncerMemoryRateLimiter?: InMemorySlidingWindowLimiter;
};

function getSharedMemoryRateLimiter(): InMemorySlidingWindowLimiter {
  globalForLimits.__billBouncerMemoryRateLimiter ??= new InMemorySlidingWindowLimiter();
  return globalForLimits.__billBouncerMemoryRateLimiter;
}

/** Forgets every in-memory counter (tests only). */
export function resetMemoryRateLimiterForTests(): void {
  globalForLimits.__billBouncerMemoryRateLimiter = undefined;
}

// ---------------------------------------------------------------------------
// Upstash sliding window (production)
// ---------------------------------------------------------------------------

/** Stateless HTTP clients, so a per-bundle cache is fine (Upstash keeps the counters). */
const upstashLimiters = new Map<LimitKind, Ratelimit>();
let rateLimitRedis: Redis | undefined;

function toUpstashDuration(windowSec: number): Duration {
  return `${windowSec} s`;
}

function getUpstashLimiter(kind: LimitKind, credentials: RedisCredentials): Ratelimit {
  let limiter = upstashLimiters.get(kind);
  if (!limiter) {
    const rule = RATE_LIMIT_RULES[kind];
    rateLimitRedis ??= new Redis({ url: credentials.url, token: credentials.token });
    limiter = new Ratelimit({
      redis: rateLimitRedis,
      limiter: Ratelimit.slidingWindow(rule.tokens, toUpstashDuration(rule.windowSec)),
      prefix: rateLimitPrefix(kind),
      analytics: false,
    });
    upstashLimiters.set(kind, limiter);
  }
  return limiter;
}

async function checkRateLimitWithUpstash(
  kind: LimitKind,
  key: string,
  credentials: RedisCredentials,
): Promise<LimitResult> {
  const verdict = await getUpstashLimiter(kind, credentials).limit(key);
  if (verdict.success) return { ok: true };
  return { ok: false, retryAfterSec: secondsUntil(verdict.reset, Date.now()) };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export async function checkRateLimit(kind: LimitKind, key: string): Promise<LimitResult> {
  const credentials = getRedisCredentials();
  if (credentials) return checkRateLimitWithUpstash(kind, key, credentials);
  return getSharedMemoryRateLimiter().tryConsume(kind, key);
}

/** Client identity for limits: first x-forwarded-for hop, else x-real-ip, else 'local'. */
export function clientKey(req: Request): string {
  const firstForwardedHop = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (firstForwardedHop) return firstForwardedHop.slice(0, MAX_CLIENT_KEY_LENGTH);
  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp.slice(0, MAX_CLIENT_KEY_LENGTH);
  return "local";
}

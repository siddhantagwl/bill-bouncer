import { beforeEach, describe, expect, it } from "vitest";
import {
  checkRateLimit,
  clientKey,
  InMemorySlidingWindowLimiter,
  MAX_ACTIVE_VISITOR_BILLS,
  RATE_LIMIT_RULES,
  rateLimitPrefix,
  resetMemoryRateLimiterForTests,
} from "./limits";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

function limiterWithClock() {
  const clock = { nowMs: Date.parse("2026-12-14T09:00:00.000Z") };
  const limiter = new InMemorySlidingWindowLimiter({ now: () => clock.nowMs });
  return { clock, limiter };
}

describe("rules", () => {
  it("default to run 40/day, custom 5/hour, sign 60/hour, call 30/hour, reset 30/hour", () => {
    expect(RATE_LIMIT_RULES).toEqual({
      run: { tokens: 40, windowSec: 86_400 },
      custom: { tokens: 5, windowSec: 3_600 },
      sign: { tokens: 60, windowSec: 3_600 },
      call: { tokens: 30, windowSec: 3_600 },
      reset: { tokens: 30, windowSec: 3_600 },
    });
    expect(MAX_ACTIVE_VISITOR_BILLS).toBe(5);
    expect(rateLimitPrefix("run")).toBe("bb:rl:run");
  });
});

describe("in-memory sliding window", () => {
  it("allows the limit, then refuses with the wait until the oldest request leaves the window", () => {
    const { clock, limiter } = limiterWithClock();
    for (let i = 0; i < 5; i += 1) expect(limiter.tryConsume("custom", "203.0.113.7")).toEqual({ ok: true });
    expect(limiter.tryConsume("custom", "203.0.113.7")).toEqual({ ok: false, retryAfterSec: 3600 });

    clock.nowMs += 30 * MINUTE_MS;
    expect(limiter.tryConsume("custom", "203.0.113.7")).toEqual({ ok: false, retryAfterSec: 1800 });

    clock.nowMs += 30 * MINUTE_MS;
    expect(limiter.tryConsume("custom", "203.0.113.7")).toEqual({ ok: true });
  });

  it("slides: old requests leave one at a time instead of resetting together", () => {
    const { clock, limiter } = limiterWithClock();
    const startMs = clock.nowMs;
    for (let i = 0; i < 5; i += 1) {
      clock.nowMs = startMs + i * 10 * MINUTE_MS;
      expect(limiter.tryConsume("custom", "client")).toEqual({ ok: true });
    }
    clock.nowMs = startMs + HOUR_MS;
    expect(limiter.tryConsume("custom", "client")).toEqual({ ok: true });
    expect(limiter.tryConsume("custom", "client")).toEqual({ ok: false, retryAfterSec: 600 });
  });

  it("doesn't count refused requests", () => {
    const { clock, limiter } = limiterWithClock();
    for (let i = 0; i < 5; i += 1) limiter.tryConsume("custom", "client");
    for (let i = 0; i < 10; i += 1) expect(limiter.tryConsume("custom", "client").ok).toBe(false);
    clock.nowMs += HOUR_MS;
    for (let i = 0; i < 5; i += 1) expect(limiter.tryConsume("custom", "client").ok).toBe(true);
  });

  it("keeps clients and kinds apart", () => {
    const { limiter } = limiterWithClock();
    for (let i = 0; i < 5; i += 1) limiter.tryConsume("custom", "client-a");
    expect(limiter.tryConsume("custom", "client-a").ok).toBe(false);
    expect(limiter.tryConsume("custom", "client-b").ok).toBe(true);
    expect(limiter.tryConsume("sign", "client-a").ok).toBe(true);
  });

  it("allows 40 runs a day", () => {
    const { clock, limiter } = limiterWithClock();
    for (let i = 0; i < 40; i += 1) expect(limiter.tryConsume("run", "client").ok).toBe(true);
    expect(limiter.tryConsume("run", "client")).toEqual({ ok: false, retryAfterSec: 86_400 });
    clock.nowMs += 24 * HOUR_MS;
    expect(limiter.tryConsume("run", "client").ok).toBe(true);
  });
});

describe("checkRateLimit (no Redis under tests)", () => {
  beforeEach(() => {
    resetMemoryRateLimiterForTests();
  });

  it("uses the in-memory window shared by the whole process", async () => {
    for (let i = 0; i < 30; i += 1) expect(await checkRateLimit("call", "198.51.100.20")).toEqual({ ok: true });
    const refused = await checkRateLimit("call", "198.51.100.20");
    expect(refused.ok).toBe(false);
    expect(refused.ok === false && refused.retryAfterSec).toBeGreaterThan(3500);
    expect(await checkRateLimit("call", "198.51.100.21")).toEqual({ ok: true });
  });
});

describe("clientKey", () => {
  function requestWith(headers: Record<string, string>): Request {
    return new Request("https://bill-bouncer.example/api/check", { method: "POST", headers });
  }

  const VERCEL = { kind: "vercel" } as const;
  const NO_TRUSTED_PROXY = { kind: "none" } as const;
  const behindProxies = (hops: number) => ({ kind: "proxies", hops }) as const;

  it("on Vercel, uses x-real-ip (set by Vercel's edge), else the x-forwarded-for Vercel wrote", () => {
    expect(clientKey(requestWith({ "x-forwarded-for": "203.0.113.7", "x-real-ip": "198.51.100.4" }), VERCEL)).toBe("198.51.100.4");
    expect(clientKey(requestWith({ "x-forwarded-for": "203.0.113.7" }), VERCEL)).toBe("203.0.113.7");
    expect(clientKey(requestWith({}), VERCEL)).toBe("unknown-client");
  });

  it("without a trusted proxy, ignores headers the client can write: a made-up x-forwarded-for gets no fresh bucket (WEBSEC-6)", () => {
    const spoofed = ["1.1.1.1", "9.9.9.1", "9.9.9.2"].map((ip) => clientKey(requestWith({ "x-forwarded-for": ip, "x-real-ip": ip }), NO_TRUSTED_PROXY));
    expect(new Set(spoofed)).toEqual(new Set(["local"]));
  });

  it("behind N trusted proxies, takes the address the outermost one saw (N from the right), never the client's own entries", () => {
    expect(clientKey(requestWith({ "x-forwarded-for": "6.6.6.6, 203.0.113.7" }), behindProxies(1))).toBe("203.0.113.7");
    expect(clientKey(requestWith({ "x-forwarded-for": "6.6.6.6, 203.0.113.7, 10.0.0.1" }), behindProxies(2))).toBe("203.0.113.7");
    expect(clientKey(requestWith({ "x-forwarded-for": "203.0.113.7" }), behindProxies(2))).toBe("unknown-client");
  });

  it("groups IPv6 addresses by their /64, so one network can't take a fresh bucket per address", () => {
    const a = clientKey(requestWith({ "x-real-ip": "2001:db8:1:2:3:4:5:6" }), VERCEL);
    const b = clientKey(requestWith({ "x-real-ip": "2001:0db8:0001:0002::9" }), VERCEL);
    expect(a).toBe("2001:db8:1:2::/64");
    expect(b).toBe(a);
    expect(clientKey(requestWith({ "x-real-ip": "::ffff:198.51.100.4" }), VERCEL)).toBe("198.51.100.4");
  });

  it("caps very long header values", () => {
    expect(clientKey(requestWith({ "x-real-ip": "a".repeat(500) }), VERCEL)).toHaveLength(100);
  });
});

/**
 * The Redis store's keys, TTLs and lock, against a minimal in-memory fake of the @upstash/redis
 * methods it calls. No network.
 */
import { describe, expect, it } from "vitest";
import {
  createRedisStore,
  RELEASE_SESSION_LOCK_SCRIPT,
  type RedisStoreClient,
  type RedisStoreOptions,
  SESSION_LOCK_MAX_WAIT_MS,
  SessionBusyError,
  WRITE_SESSION_IF_LOCK_HELD_SCRIPT,
} from "./store";
import { makeAuditEvent, makeBillRun, makeVisitorBill } from "./test-fixtures";

interface FakeEntry {
  value: string;
  expiresAtMs: number | null;
}

type SetOptions = Parameters<RedisStoreClient["set"]>[2];

/** Behaves like Upstash with automaticDeserialization: false (values come back as stored strings). */
class FakeUpstashRedis implements RedisStoreClient {
  readonly calls: { command: string; args: unknown[] }[] = [];
  private readonly entries = new Map<string, FakeEntry>();
  private readonly nowMs: () => number;

  constructor(nowMs: () => number = Date.now) {
    this.nowMs = nowMs;
  }

  /** Lets a test plant or overwrite a value directly, as another server would. */
  plant(key: string, value: string, ttlMs: number | null = null): void {
    this.entries.set(key, { value, expiresAtMs: ttlMs === null ? null : this.nowMs() + ttlMs });
  }

  peek(key: string): string | null {
    return this.liveEntry(key)?.value ?? null;
  }

  commands(name: string): unknown[][] {
    return this.calls.filter((c) => c.command === name).map((c) => c.args);
  }

  private liveEntry(key: string): FakeEntry | undefined {
    const entry = this.entries.get(key);
    if (entry && entry.expiresAtMs !== null && entry.expiresAtMs <= this.nowMs()) {
      this.entries.delete(key);
      return undefined;
    }
    return entry;
  }

  /** A network round trip: lets other pending requests run in between. */
  private async roundTrip(command: string, args: unknown[]): Promise<void> {
    this.calls.push({ command, args });
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  async get(key: string): Promise<unknown> {
    await this.roundTrip("get", [key]);
    return this.liveEntry(key)?.value ?? null;
  }

  async set(key: string, value: string, opts: SetOptions): Promise<unknown> {
    await this.roundTrip("set", [key, value, opts]);
    if ("nx" in opts && this.liveEntry(key)) return null;
    const ttlMs = "px" in opts ? opts.px : opts.ex * 1000;
    this.entries.set(key, { value, expiresAtMs: this.nowMs() + ttlMs });
    return "OK";
  }

  async del(key: string): Promise<unknown> {
    await this.roundTrip("del", [key]);
    return this.entries.delete(key) ? 1 : 0;
  }

  async eval(script: string, keys: string[], args: string[]): Promise<unknown> {
    await this.roundTrip("eval", [script, keys, args]);
    if (script === WRITE_SESSION_IF_LOCK_HELD_SCRIPT) {
      const [lockKey, sessionKey] = keys;
      const [token, json, ttlSec] = args;
      if (this.liveEntry(lockKey)?.value !== token) return 0;
      this.entries.set(sessionKey, { value: json, expiresAtMs: this.nowMs() + Number(ttlSec) * 1000 });
      return 1;
    }
    if (script !== RELEASE_SESSION_LOCK_SCRIPT) throw new Error("FakeUpstashRedis: unexpected script");
    const [lockKey] = keys;
    const [token] = args;
    if (this.liveEntry(lockKey)?.value !== token) return 0;
    this.entries.delete(lockKey);
    return 1;
  }

  async incrbyfloat(key: string, increment: number): Promise<unknown> {
    await this.roundTrip("incrbyfloat", [key, increment]);
    const entry = this.liveEntry(key);
    const total = Number(entry?.value ?? "0") + increment;
    // INCRBYFLOAT keeps the key's TTL and replies with the new value as a string.
    this.entries.set(key, { value: String(total), expiresAtMs: entry?.expiresAtMs ?? null });
    return String(total);
  }

  async expire(key: string, seconds: number): Promise<unknown> {
    await this.roundTrip("expire", [key, seconds]);
    const entry = this.liveEntry(key);
    if (!entry) return 0;
    entry.expiresAtMs = this.nowMs() + seconds * 1000;
    return 1;
  }
}

/** A store whose lock retries don't really wait (each sleep just yields). */
function fastRetryOptions(extra: RedisStoreOptions = {}): RedisStoreOptions {
  return { sleep: () => new Promise((resolve) => setTimeout(resolve, 0)), ...extra };
}

/** A store and fake that share a manual clock; sleeping advances the clock. */
function storeWithManualClock() {
  const clock = { nowMs: Date.parse("2026-12-14T09:00:00.000Z") };
  const redis = new FakeUpstashRedis(() => clock.nowMs);
  const store = createRedisStore(redis, {
    now: () => clock.nowMs,
    sleep: async (ms) => {
      clock.nowMs += ms;
    },
    random: () => 0.5,
    createLockToken: () => "our-token",
  });
  return { clock, redis, store };
}

describe("Redis store: updateSession", () => {
  it("serializes 20 concurrent updates on one session without losing any", async () => {
    const redis = new FakeUpstashRedis();
    const store = createRedisStore(redis, fastRetryOptions());
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        store.updateSession("s-concurrent", (s) => {
          s.audit.push(makeAuditEvent(`change-${i}`));
        }),
      ),
    );
    const saved = await store.getSession("s-concurrent");
    expect(saved?.audit).toHaveLength(20);
    expect(new Set(saved?.audit.map((e) => e.action)).size).toBe(20);
    expect(redis.peek("bb:lock:s-concurrent")).toBeNull();
  });

  it("locks with SET NX PX 5000, writes the session with a 24h TTL, then releases its own lock", async () => {
    const { redis, store } = storeWithManualClock();
    const saved = await store.updateSession("s-keys", (s) => {
      s.audit.push(makeAuditEvent("saved"));
    });

    expect(redis.calls.map((c) => c.command)).toEqual(["set", "get", "eval", "eval"]);
    expect(redis.commands("set")[0]).toEqual(["bb:lock:s-keys", "our-token", { nx: true, px: 5000 }]);
    expect(redis.commands("get")[0]).toEqual(["bb:s:s-keys"]);
    // The session is written only while our lock is still ours (one script, so nothing can slip in between).
    const [script, keys, args] = redis.commands("eval")[0] as [string, string[], string[]];
    expect(script).toBe(WRITE_SESSION_IF_LOCK_HELD_SCRIPT);
    expect(keys).toEqual(["bb:lock:s-keys", "bb:s:s-keys"]);
    expect(args[0]).toBe("our-token");
    expect(JSON.parse(args[1])).toEqual(saved);
    expect(args[2]).toBe("86400");
    expect(redis.commands("eval")[1]).toEqual([RELEASE_SESSION_LOCK_SCRIPT, ["bb:lock:s-keys"], ["our-token"]]);
    expect(redis.peek("bb:lock:s-keys")).toBeNull();
    expect(saved.updatedAt).toBe("2026-12-14T09:00:00.000Z");
  });

  it("waits with backoff for a lock that frees up", async () => {
    const { clock, redis, store } = storeWithManualClock();
    redis.plant("bb:lock:s-wait", "other-request", 300);
    const startMs = clock.nowMs;
    await store.updateSession("s-wait", (s) => {
      s.audit.push(makeAuditEvent("after waiting"));
    });
    expect(clock.nowMs - startMs).toBeGreaterThanOrEqual(300);
    expect(redis.commands("set").filter(([key]) => key === "bb:lock:s-wait").length).toBeGreaterThan(2);
    expect((await store.getSession("s-wait"))?.audit).toHaveLength(1);
  });

  it("gives up after about 4 seconds with a clear error, without touching the session or the other lock", async () => {
    const { clock, redis, store } = storeWithManualClock();
    redis.plant("bb:lock:s-busy", "other-request", 60_000);
    const startMs = clock.nowMs;

    const attempt = store.updateSession("s-busy", (s) => {
      s.audit.push(makeAuditEvent("never saved"));
    });
    await expect(attempt).rejects.toBeInstanceOf(SessionBusyError);
    await expect(attempt).rejects.toThrow("Please try again in a moment.");

    const waitedMs = clock.nowMs - startMs;
    expect(waitedMs).toBeLessThanOrEqual(SESSION_LOCK_MAX_WAIT_MS);
    expect(waitedMs).toBeGreaterThan(SESSION_LOCK_MAX_WAIT_MS - 300);
    expect(redis.commands("get")).toEqual([]);
    expect(redis.commands("eval")).toEqual([]);
    expect(redis.peek("bb:lock:s-busy")).toBe("other-request");
  });

  it("never overwrites a newer save after its own lock expired mid-update (MP-9)", async () => {
    const { redis, store } = storeWithManualClock();
    const newer = JSON.stringify({ id: "s-stalled", note: "scheduled by another request" });
    const attempt = store.updateSession("s-stalled", (s) => {
      // We stalled past the lock's 5 s: it expired, another request took it and saved its change.
      redis.plant("bb:lock:s-stalled", "other-request", 5_000);
      redis.plant("bb:s:s-stalled", newer, 86_400_000);
      s.audit.push(makeAuditEvent("stale change"));
    });
    await expect(attempt).rejects.toBeInstanceOf(SessionBusyError);
    expect(redis.peek("bb:s:s-stalled")).toBe(newer);
    expect(redis.peek("bb:lock:s-stalled")).toBe("other-request");
  });

  it("never deletes a lock that another request took over", async () => {
    const { redis, store } = storeWithManualClock();
    const attempt = store.updateSession("s-takeover", () => {
      // Our lock expired mid-update and another request acquired it.
      redis.plant("bb:lock:s-takeover", "other-request", 5_000);
    });
    await expect(attempt).rejects.toBeInstanceOf(SessionBusyError);
    expect(redis.commands("eval").at(-1)).toEqual([RELEASE_SESSION_LOCK_SCRIPT, ["bb:lock:s-takeover"], ["our-token"]]);
    expect(redis.peek("bb:lock:s-takeover")).toBe("other-request");
  });

  it("releases the lock and saves nothing when the change throws", async () => {
    const { redis, store } = storeWithManualClock();
    await expect(
      store.updateSession("s-throws", () => {
        throw new Error("change failed");
      }),
    ).rejects.toThrow("change failed");
    expect(redis.peek("bb:s:s-throws")).toBeNull();
    expect(redis.peek("bb:lock:s-throws")).toBeNull();
  });

  it("expires the session 24h after the last write", async () => {
    const { clock, store } = storeWithManualClock();
    await store.updateSession("s-ttl", () => undefined);
    clock.nowMs += 86_400_000 - 1;
    expect(await store.getSession("s-ttl")).not.toBeNull();
    clock.nowMs += 1;
    expect(await store.getSession("s-ttl")).toBeNull();
  });
});

describe("Redis store: other keys", () => {
  it("stores visitor bills under bb:cb:<sid>:<billId> with the given TTL", async () => {
    const { clock, redis, store } = storeWithManualClock();
    const bill = makeVisitorBill("cb-1");
    await store.putCustomBill("s-1", bill, 3600);
    expect(redis.commands("set")[0]).toEqual(["bb:cb:s-1:cb-1", JSON.stringify(bill), { ex: 3600 }]);
    expect(await store.getCustomBill("s-1", "cb-1")).toEqual(bill);

    clock.nowMs += 3_600_000;
    expect(await store.getCustomBill("s-1", "cb-1")).toBeNull();

    await store.putCustomBill("s-1", makeVisitorBill("cb-2"), 3600);
    await store.deleteCustomBill("s-1", "cb-2");
    expect(redis.commands("del")).toEqual([["bb:cb:s-1:cb-2"]]);
    expect(await store.getCustomBill("s-1", "cb-2")).toBeNull();
  });

  it("adds spend with INCRBYFLOAT and a 3-day expiry", async () => {
    const { clock, redis, store } = storeWithManualClock();
    expect(await store.getSpend("2026-12-14")).toBe(0);
    expect(await store.addSpend("2026-12-14", 0.25)).toBe(0.25);
    expect(await store.addSpend("2026-12-14", 0.5)).toBe(0.75);
    expect(await store.getSpend("2026-12-14")).toBe(0.75);
    expect(redis.commands("incrbyfloat")).toEqual([
      ["bb:spend:2026-12-14", 0.25],
      ["bb:spend:2026-12-14", 0.5],
    ]);
    expect(redis.commands("expire")).toEqual([
      ["bb:spend:2026-12-14", 259_200],
      ["bb:spend:2026-12-14", 259_200],
    ]);

    clock.nowMs += 259_200_000;
    expect(await store.getSpend("2026-12-14")).toBe(0);
  });

  it("refuses to read a spend counter it can't understand", async () => {
    const { redis, store } = storeWithManualClock();
    redis.plant("bb:spend:2026-12-14", "lots");
    await expect(store.getSpend("2026-12-14")).rejects.toThrow(/unreadable/);
  });

  it("stores replays under bb:replay:<billId> for 7 days", async () => {
    const { redis, store } = storeWithManualClock();
    const run = makeBillRun("bill-01");
    await store.setReplay("bill-01", run);
    expect(redis.commands("set")[0]).toEqual(["bb:replay:bill-01", JSON.stringify(run), { ex: 604_800 }]);
    expect(await store.getReplay("bill-01")).toEqual(run);
    expect(await store.getReplay("bill-02")).toBeNull();
  });
});

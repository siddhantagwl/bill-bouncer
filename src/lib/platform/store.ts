/**
 * Persistence. Upstash Redis in production, in-memory locally. OWNER: platform module.
 *
 * Concurrency: the browser checks up to 3 bills in parallel for the same session, so session
 * writes MUST go through updateSession(), which serializes read-modify-write per session
 * (a short Redis lock in production, a promise chain in memory).
 *
 * Keys (the same strings in both stores):
 *   bb:s:<sid>             session JSON, TTL 24h, refreshed on every write
 *   bb:lock:<sid>          update lock, SET NX PX 5000
 *   bb:cb:<sid>:<billId>   a visitor-made bill, TTL given by the caller (1h)
 *   bb:spend:<YYYY-MM-DD>  global spend counter for a UTC day (INCRBYFLOAT), TTL 3 days
 *   bb:replay:<billId>     latest live run of a seeded bill, TTL 7 days
 */
import { randomBytes } from "node:crypto";
import { Redis } from "@upstash/redis";
import type { BillRun, IncomingBill, SessionState } from "@/lib/domain/types";
import { getRedisCredentials } from "./config";

export interface Store {
  getSession(id: string): Promise<SessionState | null>;
  /** Atomically read-modify-write one session (creates it if missing). Refreshes its 24h TTL. */
  updateSession(id: string, mutate: (s: SessionState) => SessionState | void): Promise<SessionState>;
  /** Visitor-made bills live in their own key with a TTL (default 1h). */
  putCustomBill(sessionId: string, bill: IncomingBill, ttlSec: number): Promise<void>;
  getCustomBill(sessionId: string, billId: string): Promise<IncomingBill | null>;
  deleteCustomBill(sessionId: string, billId: string): Promise<void>;
  /** Adds to the global spend counter for a UTC day ('YYYY-MM-DD'); returns the new total. */
  addSpend(dayKey: string, usd: number): Promise<number>;
  getSpend(dayKey: string): Promise<number>;
  /** Latest live run of a SEEDED bill, shared across sessions (budget-aware replay). */
  getReplay(billId: string): Promise<BillRun | null>;
  setReplay(billId: string, run: BillRun): Promise<void>;
}

/** The change function updateSession() runs while it holds the session's lock. */
export type SessionMutation = (s: SessionState) => SessionState | void;

export const SESSION_TTL_SEC = 24 * 60 * 60;
/** How long a visitor-made bill is kept. Route handlers pass this to putCustomBill(). */
export const VISITOR_BILL_TTL_SEC = 60 * 60;
export const SPEND_TTL_SEC = 3 * 24 * 60 * 60;
export const REPLAY_TTL_SEC = 7 * 24 * 60 * 60;
/** The Redis lock expires on its own after this, even if its holder never releases it. */
export const SESSION_LOCK_TTL_MS = 5_000;
/** How long updateSession() keeps retrying a busy lock before giving up with SessionBusyError. */
export const SESSION_LOCK_MAX_WAIT_MS = 4_000;

/** updateSession() couldn't get the session's lock in time (another request kept it busy). */
export class SessionBusyError extends Error {
  constructor() {
    super("We're still saving another change to this session. Please try again in a moment.");
    this.name = "SessionBusyError";
  }
}

export function emptySession(id: string, now: string): SessionState {
  return { id, createdAt: now, updatedAt: now, customBills: [], runs: {}, drafts: [], calls: [], audit: [] };
}

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

/** Ids, bill ids and day keys are embedded in keys, so ':' or spaces must never appear in them. */
const KEY_PART_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

function assertSafeKeyPart(label: string, value: string): string {
  if (typeof value !== "string" || !KEY_PART_PATTERN.test(value)) {
    throw new Error(`Invalid ${label} for storage: use 1-128 letters, digits, '.', '-' or '_'.`);
  }
  return value;
}

export function sessionStoreKey(sessionId: string): string {
  return `bb:s:${assertSafeKeyPart("session id", sessionId)}`;
}

export function sessionLockKey(sessionId: string): string {
  return `bb:lock:${assertSafeKeyPart("session id", sessionId)}`;
}

export function customBillStoreKey(sessionId: string, billId: string): string {
  return `bb:cb:${assertSafeKeyPart("session id", sessionId)}:${assertSafeKeyPart("bill id", billId)}`;
}

export function spendStoreKey(dayKey: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dayKey)) throw new Error("Invalid day key for storage: expected YYYY-MM-DD.");
  return `bb:spend:${dayKey}`;
}

export function replayStoreKey(billId: string): string {
  return `bb:replay:${assertSafeKeyPart("bill id", billId)}`;
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/** Runs the caller's change on a private copy of the session and stamps updatedAt. */
function applySessionMutation(id: string, current: SessionState, mutate: SessionMutation, nowIso: string): SessionState {
  const returned: unknown = mutate(current);
  if (typeof (returned as { then?: unknown } | undefined)?.then === "function") {
    throw new Error("updateSession() needs a synchronous change function: finish async work before calling it.");
  }
  const next = (returned as SessionState | undefined) ?? current;
  if (next.id !== id) {
    throw new Error(`updateSession() can't change a session's id (from "${id}" to "${String(next.id)}").`);
  }
  return { ...next, updatedAt: nowIso };
}

function wholeSeconds(label: string, seconds: number): number {
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error(`${label} must be a positive number of seconds.`);
  return Math.ceil(seconds);
}

function assertFiniteAmount(usd: number): void {
  if (!Number.isFinite(usd)) throw new Error("Spend must be a finite number of US dollars.");
}

function parseStoredJson<T>(key: string, raw: unknown): T | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") throw new Error(`Unexpected value type stored at ${key}.`);
  return JSON.parse(raw) as T;
}

function parseStoredNumber(key: string, raw: unknown): number {
  if (raw === null || raw === undefined) return 0;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`The number stored at ${key} is unreadable.`);
  return value;
}

// ---------------------------------------------------------------------------
// In-memory store (local development and tests)
// ---------------------------------------------------------------------------

interface MemoryEntry {
  /** JSON text, so readers always get a private copy (like Redis). */
  json: string;
  expiresAtMs: number;
}

export interface MemoryStoreOptions {
  /** Clock in ms, for TTL emulation. Default Date.now. */
  now?: () => number;
}

const MEMORY_SWEEP_INTERVAL_MS = 60_000;

/** Per-key promise chain: each task starts only after the previous one for the same key settled. */
class KeyedPromiseMutex {
  private readonly tails = new Map<string, Promise<void>>();

  async runExclusive<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => current);
    this.tails.set(key, tail);
    await previous;
    try {
      return await task();
    } finally {
      release();
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }
}

class MemoryStore implements Store {
  private readonly entries = new Map<string, MemoryEntry>();
  private readonly sessionMutex = new KeyedPromiseMutex();
  private readonly now: () => number;
  private lastSweepMs: number;

  constructor(options: MemoryStoreOptions) {
    this.now = options.now ?? Date.now;
    this.lastSweepMs = this.now();
  }

  private async readEntry<T>(key: string): Promise<T | null> {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAtMs <= this.now()) {
      this.entries.delete(key);
      return null;
    }
    return JSON.parse(entry.json) as T;
  }

  private async writeEntry(key: string, value: unknown, ttlSec: number): Promise<void> {
    const nowMs = this.now();
    this.entries.set(key, { json: JSON.stringify(value), expiresAtMs: nowMs + ttlSec * 1000 });
    if (nowMs - this.lastSweepMs >= MEMORY_SWEEP_INTERVAL_MS) this.sweepExpiredEntries(nowMs);
  }

  private sweepExpiredEntries(nowMs: number): void {
    this.lastSweepMs = nowMs;
    for (const [key, entry] of this.entries) {
      if (entry.expiresAtMs <= nowMs) this.entries.delete(key);
    }
  }

  async getSession(id: string): Promise<SessionState | null> {
    return this.readEntry<SessionState>(sessionStoreKey(id));
  }

  async updateSession(id: string, mutate: SessionMutation): Promise<SessionState> {
    const key = sessionStoreKey(id);
    return this.sessionMutex.runExclusive(key, async () => {
      const nowIso = new Date(this.now()).toISOString();
      const current = (await this.readEntry<SessionState>(key)) ?? emptySession(id, nowIso);
      const next = applySessionMutation(id, current, mutate, nowIso);
      await this.writeEntry(key, next, SESSION_TTL_SEC);
      return next;
    });
  }

  async putCustomBill(sessionId: string, bill: IncomingBill, ttlSec: number): Promise<void> {
    await this.writeEntry(customBillStoreKey(sessionId, bill.id), bill, wholeSeconds("ttlSec", ttlSec));
  }

  async getCustomBill(sessionId: string, billId: string): Promise<IncomingBill | null> {
    return this.readEntry<IncomingBill>(customBillStoreKey(sessionId, billId));
  }

  async deleteCustomBill(sessionId: string, billId: string): Promise<void> {
    this.entries.delete(customBillStoreKey(sessionId, billId));
  }

  async addSpend(dayKey: string, usd: number): Promise<number> {
    assertFiniteAmount(usd);
    const key = spendStoreKey(dayKey);
    // No await between the read and the write, so concurrent calls can't lose an increment.
    const entry = this.entries.get(key);
    const previous = entry && entry.expiresAtMs > this.now() ? (JSON.parse(entry.json) as number) : 0;
    const total = previous + usd;
    await this.writeEntry(key, total, SPEND_TTL_SEC);
    return total;
  }

  async getSpend(dayKey: string): Promise<number> {
    return (await this.readEntry<number>(spendStoreKey(dayKey))) ?? 0;
  }

  async getReplay(billId: string): Promise<BillRun | null> {
    return this.readEntry<BillRun>(replayStoreKey(billId));
  }

  async setReplay(billId: string, run: BillRun): Promise<void> {
    await this.writeEntry(replayStoreKey(billId), run, REPLAY_TTL_SEC);
  }
}

export function createMemoryStore(options: MemoryStoreOptions = {}): Store {
  return new MemoryStore(options);
}

// ---------------------------------------------------------------------------
// Upstash Redis store (production)
// ---------------------------------------------------------------------------

/**
 * The @upstash/redis methods this store calls. The production client is created with
 * `automaticDeserialization: false`, so values come back exactly as stored (strings) and this
 * module does its own JSON. Tests pass a small fake with the same methods.
 */
export interface RedisStoreClient {
  get(key: string): Promise<unknown>;
  set(key: string, value: string, opts: { ex: number } | { nx: true; px: number }): Promise<unknown>;
  del(key: string): Promise<unknown>;
  eval(script: string, keys: string[], args: string[]): Promise<unknown>;
  incrbyfloat(key: string, increment: number): Promise<unknown>;
  expire(key: string, seconds: number): Promise<unknown>;
}

/**
 * Writes the session only while the lock still holds our token, in one step. A request that
 * stalled past the lock's 5 s (a slow network, a cold start) must not overwrite what the
 * request that took the lock over has saved since: it gets 0 and saves nothing.
 * KEYS: lock, session. ARGV: token, session JSON, TTL in seconds.
 */
export const WRITE_SESSION_IF_LOCK_HELD_SCRIPT = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  redis.call("SET", KEYS[2], ARGV[2], "EX", ARGV[3])
  return 1
end
return 0
`;

/** Deletes the lock only if it still holds our token (it may have expired and been taken by someone else). */
export const RELEASE_SESSION_LOCK_SCRIPT = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
end
return 0
`;

export interface RedisStoreOptions {
  /** Clock in ms (lock wait deadline, updatedAt). Default Date.now. */
  now?: () => number;
  /** Waits between lock attempts. Default setTimeout. */
  sleep?: (ms: number) => Promise<void>;
  /** Jitter source in [0, 1). Default Math.random. */
  random?: () => number;
  /** Unique token proving which request holds a lock. Default 16 random bytes as hex. */
  createLockToken?: () => string;
}

const LOCK_RETRY_FIRST_DELAY_MS = 25;
const LOCK_RETRY_MAX_DELAY_MS = 250;

/** Exponential backoff with "equal jitter": half the step is fixed, half is random. */
function lockRetryDelayMs(attempt: number, random: () => number): number {
  const step = Math.min(LOCK_RETRY_MAX_DELAY_MS, LOCK_RETRY_FIRST_DELAY_MS * 2 ** attempt);
  return Math.round(step / 2 + random() * (step / 2));
}

function sleepWithTimeout(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class RedisStore implements Store {
  private readonly redis: RedisStoreClient;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  private readonly createLockToken: () => string;

  constructor(redis: RedisStoreClient, options: RedisStoreOptions) {
    this.redis = redis;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? sleepWithTimeout;
    this.random = options.random ?? Math.random;
    this.createLockToken = options.createLockToken ?? (() => randomBytes(16).toString("hex"));
  }

  /** SET NX PX until it succeeds; gives up with SessionBusyError after about 4 seconds. */
  private async acquireSessionLock(lockKey: string): Promise<string> {
    const token = this.createLockToken();
    const deadlineMs = this.now() + SESSION_LOCK_MAX_WAIT_MS;
    for (let attempt = 0; ; attempt += 1) {
      const reply = await this.redis.set(lockKey, token, { nx: true, px: SESSION_LOCK_TTL_MS });
      if (reply === "OK") return token;
      const delayMs = lockRetryDelayMs(attempt, this.random);
      if (this.now() + delayMs > deadlineMs) throw new SessionBusyError();
      await this.sleep(delayMs);
    }
  }

  private async releaseSessionLock(lockKey: string, token: string): Promise<void> {
    await this.redis.eval(RELEASE_SESSION_LOCK_SCRIPT, [lockKey], [token]);
  }

  private async readJson<T>(key: string): Promise<T | null> {
    return parseStoredJson<T>(key, await this.redis.get(key));
  }

  private async writeJson(key: string, value: unknown, ttlSec: number): Promise<void> {
    await this.redis.set(key, JSON.stringify(value), { ex: ttlSec });
  }

  async getSession(id: string): Promise<SessionState | null> {
    return this.readJson<SessionState>(sessionStoreKey(id));
  }

  async updateSession(id: string, mutate: SessionMutation): Promise<SessionState> {
    const key = sessionStoreKey(id);
    const lockKey = sessionLockKey(id);
    const token = await this.acquireSessionLock(lockKey);
    try {
      const nowIso = new Date(this.now()).toISOString();
      const current = (await this.readJson<SessionState>(key)) ?? emptySession(id, nowIso);
      const next = applySessionMutation(id, current, mutate, nowIso);
      const written = await this.redis.eval(WRITE_SESSION_IF_LOCK_HELD_SCRIPT, [lockKey, key], [token, JSON.stringify(next), String(SESSION_TTL_SEC)]);
      // Our lock expired and someone else holds it: their newer state stands, the browser retries.
      if (Number(written) !== 1) throw new SessionBusyError();
      return next;
    } finally {
      await this.releaseSessionLock(lockKey, token);
    }
  }

  async putCustomBill(sessionId: string, bill: IncomingBill, ttlSec: number): Promise<void> {
    await this.writeJson(customBillStoreKey(sessionId, bill.id), bill, wholeSeconds("ttlSec", ttlSec));
  }

  async getCustomBill(sessionId: string, billId: string): Promise<IncomingBill | null> {
    return this.readJson<IncomingBill>(customBillStoreKey(sessionId, billId));
  }

  async deleteCustomBill(sessionId: string, billId: string): Promise<void> {
    await this.redis.del(customBillStoreKey(sessionId, billId));
  }

  async addSpend(dayKey: string, usd: number): Promise<number> {
    assertFiniteAmount(usd);
    const key = spendStoreKey(dayKey);
    const total = await this.redis.incrbyfloat(key, usd);
    await this.redis.expire(key, SPEND_TTL_SEC);
    return parseStoredNumber(key, total);
  }

  async getSpend(dayKey: string): Promise<number> {
    const key = spendStoreKey(dayKey);
    return parseStoredNumber(key, await this.redis.get(key));
  }

  async getReplay(billId: string): Promise<BillRun | null> {
    return this.readJson<BillRun>(replayStoreKey(billId));
  }

  async setReplay(billId: string, run: BillRun): Promise<void> {
    await this.writeJson(replayStoreKey(billId), run, REPLAY_TTL_SEC);
  }
}

export function createRedisStore(redis: RedisStoreClient, options: RedisStoreOptions = {}): Store {
  return new RedisStore(redis, options);
}

// ---------------------------------------------------------------------------
// The process-wide store
// ---------------------------------------------------------------------------

/**
 * Kept on globalThis: Next can load route handlers as separate bundles, and `next dev` reloads
 * modules, but they must all see the same in-memory data.
 */
const globalForStore = globalThis as typeof globalThis & { __billBouncerStore?: Store };

export function getStore(): Store {
  if (!globalForStore.__billBouncerStore) {
    const credentials = getRedisCredentials();
    globalForStore.__billBouncerStore = credentials
      ? createRedisStore(
          new Redis({ url: credentials.url, token: credentials.token, automaticDeserialization: false }),
        )
      : createMemoryStore();
  }
  return globalForStore.__billBouncerStore;
}

/** Drops the process-wide store so the next getStore() starts empty (tests only). */
export function resetStoreForTests(): void {
  globalForStore.__billBouncerStore = undefined;
}

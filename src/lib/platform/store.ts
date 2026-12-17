/**
 * Persistence. Upstash Redis in production, in-memory locally. OWNER: platform module.
 *
 * Concurrency: the browser checks up to 3 bills in parallel for the same session, so session
 * writes MUST go through updateSession(), which serializes read-modify-write per session
 * (a short Redis lock in production, a promise chain in memory).
 */
import type { BillRun, IncomingBill, SessionState } from "@/lib/domain/types";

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

export function getStore(): Store {
  throw new Error("not implemented: platform.getStore");
}

export function emptySession(id: string, now: string): SessionState {
  return { id, createdAt: now, updatedAt: now, customBills: [], runs: {}, drafts: [], calls: [], audit: [] };
}

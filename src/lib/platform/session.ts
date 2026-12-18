/**
 * Signed session cookie + session loading. Route handlers only (uses next/headers cookies()).
 * OWNER: platform module.
 *
 * The cookie is 'bb_sid' = 'id.hmac' (see signing.ts): HttpOnly, SameSite=Lax, Secure in
 * production, 24h, path '/'. Cookies can only be set in a Route Handler (or a Server Function),
 * never while a Server Component renders, so call getSessionId()/resetSessionId() from routes.
 */
import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import type { AuditEvent, CustomBillRef, SessionState } from "@/lib/domain/types";
import { getConfig } from "./config";
import { signSessionCookie, verifySessionCookie } from "./signing";
import { emptySession, getStore } from "./store";

export const SESSION_COOKIE_NAME = "bb_sid";
export const SESSION_COOKIE_MAX_AGE_SEC = 24 * 60 * 60;
/** Visitor-made bills are removed (with their runs and unsigned drafts) one hour after creation. */
export const VISITOR_BILL_MAX_AGE_MS = 60 * 60 * 1000;

type CookieStore = Awaited<ReturnType<typeof cookies>>;

/** The attributes the session cookie is always set with. */
export function sessionCookieOptions(): {
  httpOnly: true;
  sameSite: "lax";
  secure: boolean;
  maxAge: number;
  path: "/";
} {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: getConfig().isProduction,
    maxAge: SESSION_COOKIE_MAX_AGE_SEC,
    path: "/",
  };
}

/** 128 random bits as hex. */
export function createSessionId(): string {
  return randomBytes(16).toString("hex");
}

function issueNewSessionCookie(cookieStore: CookieStore): string {
  const id = createSessionId();
  cookieStore.set(SESSION_COOKIE_NAME, signSessionCookie(id), sessionCookieOptions());
  return id;
}

/** Reads the signed 'bb_sid' cookie, or creates a new session id and sets the cookie (HttpOnly, SameSite=Lax, 24h). */
export async function getSessionId(): Promise<string> {
  const cookieStore = await cookies();
  const cookieValue = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  const existingId = cookieValue ? verifySessionCookie(cookieValue) : null;
  if (existingId) return existingId;
  return issueNewSessionCookie(cookieStore);
}

/** Starts a fresh session: new id, new cookie. */
export async function resetSessionId(): Promise<string> {
  return issueNewSessionCookie(await cookies());
}

// ---------------------------------------------------------------------------
// Visitor bill expiry
// ---------------------------------------------------------------------------

function isVisitorBillExpired(ref: CustomBillRef, nowMs: number): boolean {
  const createdMs = Date.parse(ref.createdAt);
  // An unreadable timestamp counts as expired: visitor bills must never outlive their hour.
  return Number.isNaN(createdMs) || nowMs - createdMs >= VISITOR_BILL_MAX_AGE_MS;
}

export function findExpiredVisitorBillIds(state: SessionState, now: Date): string[] {
  const nowMs = now.getTime();
  return state.customBills.filter((ref) => isVisitorBillExpired(ref, nowMs)).map((ref) => ref.id);
}

export interface VisitorBillPruneResult {
  state: SessionState;
  /** Bills whose stored copies (bb:cb:<sid>:<billId>) should now be deleted. */
  removedBillIds: string[];
}

/**
 * Pure: drops visitor bills older than one hour, together with their runs and their drafts that
 * still await a signature, and records one audit event per removed bill. Scheduled (sandbox)
 * drafts, calls and earlier audit events stay as a record of what happened.
 */
export function pruneExpiredVisitorBills(state: SessionState, now: Date): VisitorBillPruneResult {
  const expiredIds = new Set(findExpiredVisitorBillIds(state, now));
  if (expiredIds.size === 0) return { state, removedBillIds: [] };

  const nowIso = now.toISOString();
  const expiryEvents: AuditEvent[] = [...expiredIds].map((billId) => ({
    at: nowIso,
    billId,
    actor: "system",
    action: "visitor-bill-expired",
    detail: "Removed a bill you added more than an hour ago. Bills you add are kept for one hour.",
  }));

  return {
    state: {
      ...state,
      customBills: state.customBills.filter((ref) => !expiredIds.has(ref.id)),
      runs: Object.fromEntries(
        Object.entries(state.runs).filter(([key, run]) => !expiredIds.has(key) && !expiredIds.has(run.billId)),
      ),
      drafts: state.drafts.filter((d) => !(expiredIds.has(d.billId) && d.status === "awaiting-signature")),
      audit: [...state.audit, ...expiryEvents],
    },
    removedBillIds: [...expiredIds],
  };
}

/**
 * Loads the session and prunes visitor bills older than 1 hour, together with their runs and
 * drafts, and deletes their stored bill keys. A session that doesn't exist yet is returned empty
 * WITHOUT being saved: it is saved by its first real change (store.updateSession creates it), so
 * a stream of cookieless requests costs no storage and no writes.
 */
export async function loadSession(id: string): Promise<SessionState> {
  const store = getStore();
  const now = new Date();
  const existing = await store.getSession(id);
  if (!existing) return emptySession(id, now.toISOString());
  if (findExpiredVisitorBillIds(existing, now).length === 0) return existing;

  // Something to prune: write under the session's lock.
  let removedBillIds: string[] = [];
  const saved = await store.updateSession(id, (current) => {
    const pruned = pruneExpiredVisitorBills(current, now);
    removedBillIds = pruned.removedBillIds;
    return pruned.state;
  });
  await Promise.all(removedBillIds.map((billId) => store.deleteCustomBill(id, billId)));
  return saved;
}

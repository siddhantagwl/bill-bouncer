/**
 * Shared plumbing for the API route handlers. Server-only. OWNER: UI module.
 *
 * Every POST runs: BotID -> rate limit -> session -> work -> store.updateSession() -> respond with
 * the updated SessionView. Errors are JSON `{ error, message, retryAfterSec? }` where `message` is
 * plain English the browser can show as is.
 */
import type { IncomingBill, SessionState, SessionView } from "@/lib/domain/types";
import { isLikelyBot } from "@/lib/platform/botid";
import { getBudget } from "@/lib/platform/budget";
import { getConfig } from "@/lib/platform/config";
import { checkRateLimit, clientKey, type LimitKind } from "@/lib/platform/limits";
import { getStore, SessionBusyError } from "@/lib/platform/store";
import { getInboxBill } from "@/lib/seed";
import { buildSessionView } from "@/lib/view";

/** Machine-readable error codes the browser can branch on. */
export type ApiErrorCode =
  | "bot-detected"
  | "rate-limited"
  | "budget-exhausted"
  | "session-busy"
  | "bad-request"
  | "not-found"
  | "already-scheduled"
  | "too-many-bills"
  | "file-too-large"
  | "not-a-pdf"
  | "pdf-not-readable"
  | "not-checked"
  | "server-error";

export interface ApiErrorBody {
  error: ApiErrorCode;
  message: string;
  retryAfterSec?: number;
}

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

export function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: NO_STORE_HEADERS });
}

export function jsonError(status: number, error: ApiErrorCode, message: string, retryAfterSec?: number): Response {
  const body: ApiErrorBody = retryAfterSec === undefined ? { error, message } : { error, message, retryAfterSec };
  const headers: Record<string, string> = { ...NO_STORE_HEADERS };
  if (retryAfterSec !== undefined) headers["Retry-After"] = String(retryAfterSec);
  return Response.json(body, { status, headers });
}

/** "about 3 minutes", "about 2 hours": for retry hints. */
export function describeWaitTime(seconds: number): string {
  if (seconds < 90) return "a minute";
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return `about ${minutes} minutes`;
  const hours = Math.round(minutes / 60);
  return hours === 1 ? "about an hour" : `about ${hours} hours`;
}

const RATE_LIMIT_MESSAGES: Record<LimitKind, string> = {
  run: "You've checked a lot of bills today.",
  custom: "You've added a lot of bills this hour.",
  sign: "You've signed a lot of payments this hour.",
  call: "You've made a lot of calls this hour.",
  reset: "You've started over a lot this hour.",
};

/**
 * BotID, then the per-client rate limit. Returns a ready error Response when the request must stop,
 * or null when it may continue.
 */
export async function guardPostRequest(req: Request, limitKind: LimitKind | null): Promise<Response | null> {
  if (await isLikelyBot()) {
    return jsonError(403, "bot-detected", "This request looked automated, so we didn't run it. Please reload the page and try again.");
  }
  if (limitKind === null) return null;
  const limit = await checkRateLimit(limitKind, clientKey(req));
  if (!limit.ok) {
    return jsonError(
      429,
      "rate-limited",
      `${RATE_LIMIT_MESSAGES[limitKind]} Please try again in ${describeWaitTime(limit.retryAfterSec)}.`,
      limit.retryAfterSec,
    );
  }
  return null;
}

/** The store couldn't get the session's lock: tell the browser to retry shortly. */
export function sessionBusyResponse(error: SessionBusyError): Response {
  return jsonError(503, "session-busy", error.message, 2);
}

/**
 * Runs a route's work and maps SessionBusyError to a 503 with a retry hint. Anything else is a
 * real bug and surfaces as Next's 500.
 */
export async function withSessionBusyHandling(work: () => Promise<Response>): Promise<Response> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof SessionBusyError) return sessionBusyResponse(error);
    throw error;
  }
}

export async function buildViewForSession(state: SessionState): Promise<SessionView> {
  return buildSessionView(state, { budget: await getBudget(), offline: getConfig().offline });
}

/** Reads a JSON body, or returns null when it isn't valid JSON. */
export async function readJsonBody(req: Request): Promise<unknown> {
  const text = await req.text();
  if (text.trim() === "") return null;
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

/** Bill ids are short slugs ('bill-01', 'cb-3f2a...'); anything else is rejected before lookups. */
const BILL_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function isWellFormedBillId(value: unknown): value is string {
  return typeof value === "string" && BILL_ID_PATTERN.test(value);
}

/** Reads `{ billId }` from a JSON body. */
export async function readBillIdFromBody(req: Request): Promise<string | null> {
  const body = await readJsonBody(req);
  if (typeof body !== "object" || body === null) return null;
  const billId = (body as { billId?: unknown }).billId;
  return isWellFormedBillId(billId) ? billId : null;
}

/** A seeded bill, or one of this session's visitor bills (from its own 1-hour key). */
export async function findBillForSession(sessionId: string, state: SessionState, billId: string): Promise<IncomingBill | null> {
  const seeded = getInboxBill(billId);
  if (seeded) return seeded;
  const isThisSessionsBill = state.customBills.some((ref) => ref.id === billId);
  if (!isThisSessionsBill) return null;
  return getStore().getCustomBill(sessionId, billId);
}

export function billNotFoundResponse(): Response {
  return jsonError(404, "not-found", "We couldn't find that bill. Bills you add are removed after an hour; reload the page to see the current list.");
}

export function isSeededBill(bill: IncomingBill): boolean {
  return bill.source === "seed";
}

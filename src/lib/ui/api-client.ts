/**
 * Browser-side calls to the API routes. Each returns the parsed body or throws ApiRequestError
 * with a plain-English message. OWNER: UI module.
 */
import type {
  BillRun,
  CallOutcome,
  InboxItem,
  PaymentDraft,
  ScamFormFields,
  SessionView,
} from "@/lib/domain/types";

export interface SignResult {
  draftId: string;
  ok: boolean;
  reason?: string;
}

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterSec: number | null;

  constructor(status: number, code: string, message: string, retryAfterSec: number | null) {
    super(message);
    this.name = "ApiRequestError";
    this.status = status;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}

const GENERIC_FAILURE_MESSAGE = "Something went wrong on our side. Please try again in a moment.";

function readErrorBody(body: unknown): { code: string; message: string; retryAfterSec: number | null } | null {
  if (typeof body !== "object" || body === null) return null;
  const { error, message, retryAfterSec } = body as { error?: unknown; message?: unknown; retryAfterSec?: unknown };
  if (typeof error !== "string" || typeof message !== "string") return null;
  return { code: error, message, retryAfterSec: typeof retryAfterSec === "number" ? retryAfterSec : null };
}

async function parseJsonSafely(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text === "") return null;
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

const SESSION_BUSY_RETRIES = 2;

/**
 * A live check is a few seconds; 90 s means something upstream is stuck (for example a bot-check
 * script that failed to load and never released the request). Fail visibly instead of spinning.
 */
export const API_REQUEST_TIMEOUT_MS = 90_000;

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class ApiRequestTimeoutError extends Error {}

/** Races the request against a timer, so even a wrapped fetch that never settles can't hang the UI. */
function fetchWithDeadline(path: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new ApiRequestTimeoutError());
    }, timeoutMs);
  });
  const request = fetch(path, { ...init, signal: controller.signal, credentials: "same-origin", cache: "no-store" });
  return Promise.race([request, deadline]).finally(() => clearTimeout(timer));
}

async function requestApi<T>(path: string, init: RequestInit = {}): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    let response: Response;
    try {
      response = await fetchWithDeadline(path, init, API_REQUEST_TIMEOUT_MS);
    } catch (error) {
      if (error instanceof ApiRequestTimeoutError || (error instanceof DOMException && error.name === "AbortError")) {
        throw new ApiRequestError(0, "timeout", "The server took too long to answer. Please try again.", null);
      }
      if (error instanceof TypeError) {
        throw new ApiRequestError(0, "network", "We couldn't reach the server. Check your connection and try again.", null);
      }
      throw error;
    }
    const body = await parseJsonSafely(response);
    if (response.ok) return body as T;

    const problem = readErrorBody(body);
    // The session was busy saving another change (bills are checked 3 at a time): retry shortly.
    if (response.status === 503 && problem?.code === "session-busy" && attempt < SESSION_BUSY_RETRIES) {
      await waitMs((problem.retryAfterSec ?? 1) * 1000);
      continue;
    }
    throw new ApiRequestError(
      response.status,
      problem?.code ?? "server-error",
      problem?.message ?? GENERIC_FAILURE_MESSAGE,
      problem?.retryAfterSec ?? null,
    );
  }
}

function postJson<T>(path: string, body: unknown): Promise<T> {
  return requestApi<T>(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

export function fetchSessionView(): Promise<SessionView> {
  return requestApi<SessionView>("/api/session");
}

export function postCheckBill(billId: string): Promise<{ run: BillRun; draft: PaymentDraft | null; view: SessionView }> {
  return postJson("/api/check", { billId });
}

export function postScamFormBill(fields: ScamFormFields): Promise<{ item: InboxItem; view: SessionView }> {
  return postJson("/api/bills", { kind: "scam-form", fields });
}

export function postPdfBill(file: File): Promise<{ item: InboxItem; view: SessionView }> {
  const form = new FormData();
  form.append("file", file);
  return requestApi("/api/bills", { method: "POST", body: form });
}

export function postSignDrafts(items: { draftId: string; token: string }[]): Promise<{ results: SignResult[]; view: SessionView }> {
  return postJson("/api/sign", { items });
}

export function postCallSupplier(billId: string): Promise<{ outcome: CallOutcome; view: SessionView }> {
  return postJson("/api/call", { billId });
}

export function postResetSession(): Promise<{ view: SessionView }> {
  return postJson("/api/reset", {});
}

export function fetchScamFormDefaults(): Promise<{ fields: ScamFormFields }> {
  return requestApi("/api/bills/scam-form");
}

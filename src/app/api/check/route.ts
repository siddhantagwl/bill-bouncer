/**
 * POST /api/check { billId }: check one bill (intake -> extractor -> checks -> agent -> re-check).
 *
 * Budget (design section 3), for live runs only (offline runs are scripted and cost $0):
 * - seeded bill, budget in replay mode or exhausted, and a stored live run exists -> replay it
 * - budget exhausted and nothing to replay -> 429 budget-exhausted
 * - otherwise reserve the worst-case cost of one run (atomic; refused if it would pass the cap,
 *   then replay or 429 as above), run live, settle to the real cost, and store a live seeded run
 *   for later replay when nothing in this session shaped it
 */
import { after } from "next/server";
import type { BillRun, IncomingBill, PaymentDraft, RunBillResult, SessionState } from "@/lib/domain/types";
import { estimateWorstCaseRunUsd } from "@/lib/agent/cost";
import { runBill } from "@/lib/agent/pipeline";
import { buildDraftForVerifiedRun, recheckRunAgainstSessionDrafts } from "@/lib/payments/verified-run-draft";
import { getBudget, reserveLiveRunSpend, settleLiveRunSpend, type LiveRunReservation } from "@/lib/platform/budget";
import { getConfig } from "@/lib/platform/config";
import { getSessionId, loadSession } from "@/lib/platform/session";
import { getStore } from "@/lib/platform/store";
import { flushTelemetry } from "@/lib/platform/telemetry";
import { canStoreRunForReplay, relabelRunAsReplay, replayAuditEvents } from "@/lib/ui/replay";
import {
  billNotFoundResponse,
  buildViewForSession,
  findBillForSession,
  guardPostRequest,
  isSeededBill,
  jsonError,
  jsonResponse,
  readBillIdFromBody,
  withSessionBusyHandling,
} from "@/lib/ui/route-support";
import { applyBillRunToSession, BillAlreadyScheduledError, billHasScheduledPayment } from "@/lib/ui/session-updates";

const ALREADY_SCHEDULED_MESSAGE = "This bill already has a payment scheduled, so there's nothing left to check.";

type RunPlan =
  | { kind: "live"; reservation: Extract<LiveRunReservation, { ok: true }> }
  | { kind: "offline" }
  | { kind: "replay"; storedRun: BillRun }
  | { kind: "refuse" };

async function findStoredReplay(bill: IncomingBill): Promise<BillRun | null> {
  return isSeededBill(bill) ? getStore().getReplay(bill.id) : null;
}

async function planBillRun(bill: IncomingBill): Promise<RunPlan> {
  const config = getConfig();
  if (config.offline) return { kind: "offline" };
  const budget = await getBudget();
  if (budget.replayMode || budget.exhausted) {
    const storedRun = await findStoredReplay(bill);
    if (storedRun) return { kind: "replay", storedRun };
  }
  if (budget.exhausted) return { kind: "refuse" };
  // Reserve before running, so requests that start together can't all spend the same headroom.
  const reservation = await reserveLiveRunSpend(estimateWorstCaseRunUsd(config.modelId));
  if (reservation.ok) return { kind: "live", reservation };
  const storedRun = await findStoredReplay(bill);
  return storedRun ? { kind: "replay", storedRun } : { kind: "refuse" };
}

/** A stored live run for this session: re-checked against this session's payments, then the same payment gate as a fresh run. */
function replayStoredRun(sessionId: string, storedRun: BillRun, existingDrafts: PaymentDraft[]): RunBillResult {
  const nowIso = new Date().toISOString();
  const run = recheckRunAgainstSessionDrafts(relabelRunAsReplay(storedRun, nowIso), existingDrafts);
  const { draft } = buildDraftForVerifiedRun({ sessionId, run, existingDrafts, nowIso });
  return { run, draft, audit: replayAuditEvents(run, draft, nowIso) };
}

async function runBillNow(sessionId: string, state: SessionState, bill: IncomingBill, plan: Exclude<RunPlan, { kind: "refuse" }>): Promise<RunBillResult> {
  // Every draft in the session: the checks compare the bill with other bills' payments (the same
  // invoice, about the same amount, an order already used up), and the gate allows one per bill.
  const existingDrafts = state.drafts;
  if (plan.kind === "replay") return replayStoredRun(sessionId, plan.storedRun, existingDrafts);
  if (plan.kind === "offline") return runBill({ sessionId, bill, offline: true, existingDrafts });

  // If runBill throws (a bug, not a model failure), the reservation stays spent: we can't know the cost.
  const result = await runBill({ sessionId, bill, offline: false, existingDrafts });
  await settleLiveRunSpend(plan.reservation, result.run.cost.usd);
  if (isSeededBill(bill) && canStoreRunForReplay(result.run, existingDrafts)) await getStore().setReplay(bill.id, result.run);
  return result;
}

export async function POST(req: Request): Promise<Response> {
  const blocked = await guardPostRequest(req, "run");
  if (blocked) return blocked;

  return withSessionBusyHandling(async () => {
    const sessionId = await getSessionId();
    const state = await loadSession(sessionId);

    const billId = await readBillIdFromBody(req);
    if (!billId) return jsonError(400, "bad-request", "Please say which bill to check.");
    const bill = await findBillForSession(sessionId, state, billId);
    if (!bill) return billNotFoundResponse();
    if (billHasScheduledPayment(state, billId)) return jsonError(409, "already-scheduled", ALREADY_SCHEDULED_MESSAGE);

    const plan = await planBillRun(bill);
    if (plan.kind === "refuse") {
      return jsonError(
        429,
        "budget-exhausted",
        "Today's free AI budget is used up, so we can't check this bill live right now. It resets at midnight UTC.",
      );
    }

    const result = await runBillNow(sessionId, state, bill, plan);
    after(() => flushTelemetry());

    let saved: SessionState;
    try {
      saved = await getStore().updateSession(sessionId, (current) => applyBillRunToSession(current, result));
    } catch (error) {
      if (error instanceof BillAlreadyScheduledError) return jsonError(409, "already-scheduled", ALREADY_SCHEDULED_MESSAGE);
      throw error;
    }

    return jsonResponse({ run: result.run, draft: result.draft, view: await buildViewForSession(saved) });
  });
}

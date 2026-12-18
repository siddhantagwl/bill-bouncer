/**
 * POST /api/check { billId }: check one bill (intake -> extractor -> checks -> agent -> re-check).
 *
 * Budget (design section 3), for live runs only (offline runs are scripted and cost $0):
 * - seeded bill, budget in replay mode or exhausted, and a stored live run exists -> replay it
 * - budget exhausted and nothing to replay -> 429 budget-exhausted
 * - otherwise run live; record the spend; store live seeded runs for later replay
 */
import { after } from "next/server";
import type { BillRun, IncomingBill, RunBillResult, SessionState } from "@/lib/domain/types";
import { runBill } from "@/lib/agent/pipeline";
import { getBudget, recordSpend } from "@/lib/platform/budget";
import { getConfig } from "@/lib/platform/config";
import { getSessionId, loadSession } from "@/lib/platform/session";
import { getStore } from "@/lib/platform/store";
import { flushTelemetry } from "@/lib/platform/telemetry";
import { getVendor } from "@/lib/seed";
import { createDraftForReplayedRun, relabelRunAsReplay, replayAuditEvents } from "@/lib/ui/replay";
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

type RunPlan = { kind: "live" } | { kind: "offline" } | { kind: "replay"; storedRun: BillRun } | { kind: "refuse" };

async function planBillRun(bill: IncomingBill): Promise<RunPlan> {
  if (getConfig().offline) return { kind: "offline" };
  const budget = await getBudget();
  if (isSeededBill(bill) && (budget.replayMode || budget.exhausted)) {
    const storedRun = await getStore().getReplay(bill.id);
    if (storedRun) return { kind: "replay", storedRun };
  }
  if (budget.exhausted) return { kind: "refuse" };
  return { kind: "live" };
}

function replayStoredRun(sessionId: string, storedRun: BillRun): RunBillResult {
  const nowIso = new Date().toISOString();
  const run = relabelRunAsReplay(storedRun, nowIso);
  const vendor = run.report.vendorId ? getVendor(run.report.vendorId) : null;
  const draft = createDraftForReplayedRun({ sessionId, run, vendor, nowIso });
  return { run, draft, audit: replayAuditEvents(run, draft, nowIso) };
}

async function runBillNow(sessionId: string, bill: IncomingBill, plan: RunPlan): Promise<RunBillResult> {
  if (plan.kind === "replay") return replayStoredRun(sessionId, plan.storedRun);
  const result = await runBill({ sessionId, bill, offline: plan.kind === "offline" });
  if (result.run.mode === "live") {
    await recordSpend(result.run.cost.usd);
    if (isSeededBill(bill) && result.run.status === "done") await getStore().setReplay(bill.id, result.run);
  }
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

    const result = await runBillNow(sessionId, bill, plan);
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

/**
 * POST /api/call { billId }: call the supplier back at the number ON FILE (scripted).
 * A confirmed fraud raises the bill's lane to 'blocked'.
 */
import type { CallOutcome } from "@/lib/domain/types";
import { callSupplier } from "@/lib/payments/call";
import { getSessionId, loadSession } from "@/lib/platform/session";
import { getStore } from "@/lib/platform/store";
import {
  billNotFoundResponse,
  buildViewForSession,
  findBillForSession,
  guardPostRequest,
  jsonError,
  jsonResponse,
  readBillIdFromBody,
  withSessionBusyHandling,
} from "@/lib/ui/route-support";

export async function POST(req: Request): Promise<Response> {
  const blocked = await guardPostRequest(req, "call");
  if (blocked) return blocked;

  return withSessionBusyHandling(async () => {
    const sessionId = await getSessionId();
    const state = await loadSession(sessionId);

    const billId = await readBillIdFromBody(req);
    if (!billId) return jsonError(400, "bad-request", "Please say which supplier to call.");
    const bill = await findBillForSession(sessionId, state, billId);
    if (!bill) return billNotFoundResponse();

    const nowIso = new Date().toISOString();
    let outcome: CallOutcome | null = null;
    const saved = await getStore().updateSession(sessionId, (current) => {
      const called = callSupplier(current, bill, nowIso);
      outcome = called.outcome;
      return called.state;
    });
    return jsonResponse({ outcome, view: await buildViewForSession(saved) });
  });
}

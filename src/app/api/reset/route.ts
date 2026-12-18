/**
 * POST /api/reset: start over with a fresh session. The old session's visitor bills are deleted
 * right away (they would expire within the hour anyway).
 */
import { getSessionId, loadSession, resetSessionId } from "@/lib/platform/session";
import { getStore } from "@/lib/platform/store";
import { buildViewForSession, guardPostRequest, jsonResponse, withSessionBusyHandling } from "@/lib/ui/route-support";

export async function POST(req: Request): Promise<Response> {
  const blocked = await guardPostRequest(req, "reset");
  if (blocked) return blocked;

  return withSessionBusyHandling(async () => {
    const store = getStore();
    const oldSessionId = await getSessionId();
    const oldState = await store.getSession(oldSessionId);
    if (oldState) {
      await Promise.all(oldState.customBills.map((ref) => store.deleteCustomBill(oldSessionId, ref.id)));
    }

    const newSessionId = await resetSessionId();
    const state = await loadSession(newSessionId);
    return jsonResponse({ view: await buildViewForSession(state) });
  });
}

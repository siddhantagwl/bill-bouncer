/**
 * GET /api/session: the visitor's SessionView (creates the session and its cookie on first visit).
 */
import { getSessionId, loadSession } from "@/lib/platform/session";
import { buildViewForSession, jsonResponse, withSessionBusyHandling } from "@/lib/ui/route-support";

export async function GET(): Promise<Response> {
  return withSessionBusyHandling(async () => {
    const sessionId = await getSessionId();
    const state = await loadSession(sessionId);
    return jsonResponse(await buildViewForSession(state));
  });
}

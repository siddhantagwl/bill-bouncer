/**
 * POST /api/sign { items: [{ draftId, token }] }: the owner signs payment drafts.
 * signDrafts() re-verifies every card (HMAC token, account on file, lane) and only ever creates a
 * sandbox "scheduled" record. No code path moves real money.
 */
import { z } from "zod";
import { signDrafts, type SignResultItem } from "@/lib/payments/sign";
import { getSessionId, loadSession } from "@/lib/platform/session";
import { getStore } from "@/lib/platform/store";
import {
  buildViewForSession,
  guardPostRequest,
  jsonError,
  jsonResponse,
  readJsonBody,
  withSessionBusyHandling,
} from "@/lib/ui/route-support";

const SignRequestSchema = z.object({
  items: z
    .array(z.object({ draftId: z.string().min(1).max(100), token: z.string().min(1).max(200) }))
    .min(1)
    .max(50),
});

export async function POST(req: Request): Promise<Response> {
  const blocked = await guardPostRequest(req, "sign");
  if (blocked) return blocked;

  return withSessionBusyHandling(async () => {
    const sessionId = await getSessionId();
    await loadSession(sessionId);

    const parsed = SignRequestSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) return jsonError(400, "bad-request", "Please pick at least one payment to sign.");

    const nowIso = new Date().toISOString();
    let results: SignResultItem[] = [];
    const saved = await getStore().updateSession(sessionId, (current) => {
      const signed = signDrafts(current, parsed.data.items, nowIso);
      results = signed.results;
      return signed.state;
    });
    return jsonResponse({ results, view: await buildViewForSession(saved) });
  });
}

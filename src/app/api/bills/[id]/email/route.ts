/**
 * GET /api/bills/[id]/email: the bill's email as HTML for a sandboxed <iframe sandbox>.
 * The CSP blocks scripts, images, fonts and network requests; only inline styles render.
 * Seeded emails and the "Try to scam it" emails come from our own escaped templates.
 */
import { getSessionId, loadSession } from "@/lib/platform/session";
import { emailDocumentForBill } from "@/lib/ui/email-document";
import { findBillForSession, isWellFormedBillId, withSessionBusyHandling } from "@/lib/ui/route-support";

const EMAIL_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await ctx.params;
  if (!isWellFormedBillId(id)) return new Response(emailDocumentForBill(null), { status: 404, headers: EMAIL_HEADERS });

  return withSessionBusyHandling(async () => {
    const sessionId = await getSessionId();
    const state = await loadSession(sessionId);
    const bill = await findBillForSession(sessionId, state, id);
    return new Response(emailDocumentForBill(bill), { status: bill ? 200 : 404, headers: EMAIL_HEADERS });
  });
}

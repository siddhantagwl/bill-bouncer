/**
 * GET /api/bills/[id]/pdf: the bill's original PDF, shown inline with a sandbox CSP
 * (any script or form in a visitor's PDF can't run with this site's privileges).
 */
import { getSessionId, loadSession } from "@/lib/platform/session";
import { findBillForSession, isWellFormedBillId, withSessionBusyHandling } from "@/lib/ui/route-support";

function plainTextNotFound(message: string): Response {
  return new Response(message, {
    status: 404,
    headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" },
  });
}

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await ctx.params;
  if (!isWellFormedBillId(id)) return plainTextNotFound("No such bill.");

  return withSessionBusyHandling(async () => {
    const sessionId = await getSessionId();
    const state = await loadSession(sessionId);
    const bill = await findBillForSession(sessionId, state, id);
    if (!bill?.attachment) return plainTextNotFound("This bill has no PDF.");

    const bytes = Buffer.from(bill.attachment.pdfBase64, "base64");
    const filename = bill.attachment.filename.replace(/[^A-Za-z0-9._ -]/g, "_");
    return new Response(new Uint8Array(bytes), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${filename}"`,
        "Content-Length": String(bytes.byteLength),
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox",
        "Cache-Control": "private, no-store",
        "Referrer-Policy": "no-referrer",
      },
    });
  });
}

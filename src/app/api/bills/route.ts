/**
 * POST /api/bills: add a visitor bill to this session (kept for one hour).
 * - JSON `{ kind: 'scam-form', fields: ScamFormFields }`: rendered by our own template (never visitor HTML).
 * - multipart `file`: a PDF up to 500 KB (checked by size, by the '%PDF-' magic bytes, and by
 *   measurePdfShape: a file that expands into far more content than a bill, or is locked, is
 *   refused with 415 pdf-not-readable before it is stored or parsed).
 * At most MAX_ACTIVE_VISITOR_BILLS per session (checked inside the session lock): 429 too-many-bills.
 */
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { CustomBillRef, IncomingBill, SessionState } from "@/lib/domain/types";
import { measurePdfShape } from "@/lib/intake/pdf-limits";
import { getSessionId, loadSession } from "@/lib/platform/session";
import { getStore, SessionBusyError, VISITOR_BILL_TTL_SEC } from "@/lib/platform/store";
import { renderScamFormBill, ScamFormValidationError, wrapUploadedPdf } from "@/lib/seed/render";
import { hasPdfMagicBytes, MAX_UPLOAD_PDF_BYTES, sanitizeUploadFilename } from "@/lib/ui/pdf-upload";
import {
  buildViewForSession,
  guardPostRequest,
  jsonError,
  jsonResponse,
  readJsonBody,
  withSessionBusyHandling,
} from "@/lib/ui/route-support";
import { addVisitorBillToSession, sessionHasRoomForVisitorBill, TooManyVisitorBillsError } from "@/lib/ui/session-updates";
import { inboxItemFromCustomBillRef } from "@/lib/view";

/** Room for the multipart envelope around a 500 KB file. */
const MAX_MULTIPART_BODY_BYTES = MAX_UPLOAD_PDF_BYTES + 64 * 1024;

const shortField = z.string().max(200);
const ScamFormRequestSchema = z.object({
  kind: z.literal("scam-form"),
  fields: z.object({
    supplierName: shortField,
    senderEmail: shortField,
    senderName: shortField,
    subject: shortField,
    amount: shortField,
    routingNumber: shortField,
    accountNumber: shortField,
    message: z.string().max(1000),
    hiddenNote: shortField,
  }),
});

function tooManyBillsResponse(error: TooManyVisitorBillsError): Response {
  return jsonError(429, "too-many-bills", error.message);
}

function newVisitorBillId(): string {
  return `cb-${randomBytes(6).toString("hex")}`;
}

function customBillRefFor(bill: IncomingBill, source: CustomBillRef["source"]): CustomBillRef {
  return {
    id: bill.id,
    source,
    createdAt: bill.receivedAt,
    fromName: bill.email?.fromName || bill.attachment?.filename || "Your bill",
    fromAddress: bill.email?.fromAddress ?? null,
    subject: bill.email?.subject || bill.attachment?.filename || "Bill",
    hasPdf: bill.attachment !== null,
  };
}

type BillOrError = { bill: IncomingBill; source: CustomBillRef["source"] } | { error: Response };

async function billFromScamForm(req: Request, id: string, receivedAt: string): Promise<BillOrError> {
  const parsed = ScamFormRequestSchema.safeParse(await readJsonBody(req));
  if (!parsed.success) {
    return {
      error: jsonError(400, "bad-request", "Some of the form is missing or too long. Each box takes up to 200 characters, the message up to 1,000."),
    };
  }
  try {
    return { bill: await renderScamFormBill(parsed.data.fields, { id, receivedAt }), source: "custom-form" };
  } catch (error) {
    // Only bad visitor input has a message meant for the visitor. Anything else is our bug: log it
    // and answer with a generic message, so no internals reach the browser.
    if (error instanceof ScamFormValidationError) return { error: jsonError(400, "bad-request", error.message) };
    console.error("Rendering a 'Try to scam it' bill failed", error);
    return { error: jsonError(500, "server-error", "Something went wrong making your test bill. Please try again in a moment.") };
  }
}

async function billFromPdfUpload(req: Request, id: string, receivedAt: string): Promise<BillOrError> {
  const declaredLength = Number(req.headers.get("content-length") ?? "0");
  if (declaredLength > MAX_MULTIPART_BODY_BYTES) {
    return { error: jsonError(413, "file-too-large", "That file is over 500 KB. Please pick a smaller PDF.") };
  }
  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) return { error: jsonError(400, "bad-request", "Please choose a PDF file to drop in.") };
  if (file.size > MAX_UPLOAD_PDF_BYTES) {
    return { error: jsonError(413, "file-too-large", "That file is over 500 KB. Please pick a smaller PDF.") };
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!hasPdfMagicBytes(bytes)) {
    return { error: jsonError(415, "not-a-pdf", "That file doesn't look like a PDF. Please choose a .pdf file.") };
  }
  const shape = await measurePdfShape(bytes);
  if (!shape.ok) {
    return {
      error: jsonError(
        415,
        "pdf-not-readable",
        "We can't read that PDF automatically: it's locked, or it holds far more than a bill does. Please choose a different PDF.",
      ),
    };
  }
  const bill = wrapUploadedPdf(bytes, { id, filename: sanitizeUploadFilename(file.name), receivedAt });
  return { bill, source: "custom-pdf" };
}

export async function POST(req: Request): Promise<Response> {
  const blocked = await guardPostRequest(req, "custom");
  if (blocked) return blocked;

  return withSessionBusyHandling(async () => {
    const sessionId = await getSessionId();
    const state = await loadSession(sessionId);
    // A quick answer before rendering anything; the authoritative check runs under the session lock below.
    if (!sessionHasRoomForVisitorBill(state)) return tooManyBillsResponse(new TooManyVisitorBillsError());

    const id = newVisitorBillId();
    const receivedAt = new Date().toISOString();
    const isMultipart = (req.headers.get("content-type") ?? "").toLowerCase().startsWith("multipart/form-data");
    const made = isMultipart ? await billFromPdfUpload(req, id, receivedAt) : await billFromScamForm(req, id, receivedAt);
    if ("error" in made) return made.error;

    const store = getStore();
    await store.putCustomBill(sessionId, made.bill, VISITOR_BILL_TTL_SEC);
    const ref = customBillRefFor(made.bill, made.source);
    let saved: SessionState;
    try {
      // The count check and the insert happen in one locked change, so parallel uploads can't pass the limit.
      saved = await store.updateSession(sessionId, (current) => addVisitorBillToSession(current, ref));
    } catch (error) {
      if (!(error instanceof TooManyVisitorBillsError || error instanceof SessionBusyError)) throw error;
      await store.deleteCustomBill(sessionId, id);
      if (error instanceof TooManyVisitorBillsError) return tooManyBillsResponse(error);
      throw error;
    }
    return jsonResponse({ item: inboxItemFromCustomBillRef(ref), view: await buildViewForSession(saved) });
  });
}

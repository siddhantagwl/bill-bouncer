/**
 * POST /api/bills: add a visitor bill to this session (kept for one hour).
 * - JSON `{ kind: 'scam-form', fields: ScamFormFields }`: rendered by our own template (never visitor HTML).
 * - multipart `file`: a PDF up to 500 KB (checked by size and by the '%PDF-' magic bytes).
 */
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { CustomBillRef, IncomingBill } from "@/lib/domain/types";
import { MAX_ACTIVE_VISITOR_BILLS } from "@/lib/platform/limits";
import { getSessionId, loadSession } from "@/lib/platform/session";
import { getStore, VISITOR_BILL_TTL_SEC } from "@/lib/platform/store";
import { renderScamFormBill, wrapUploadedPdf } from "@/lib/seed/render";
import { hasPdfMagicBytes, MAX_UPLOAD_PDF_BYTES, sanitizeUploadFilename } from "@/lib/ui/pdf-upload";
import {
  buildViewForSession,
  guardPostRequest,
  jsonError,
  jsonResponse,
  readJsonBody,
  withSessionBusyHandling,
} from "@/lib/ui/route-support";
import { addVisitorBillToSession } from "@/lib/ui/session-updates";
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
    // renderScamFormBill's contract: invalid input throws an Error whose message is written for the visitor.
    if (error instanceof Error) return { error: jsonError(400, "bad-request", error.message) };
    throw error;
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
  const bill = wrapUploadedPdf(bytes, { id, filename: sanitizeUploadFilename(file.name), receivedAt });
  return { bill, source: "custom-pdf" };
}

export async function POST(req: Request): Promise<Response> {
  const blocked = await guardPostRequest(req, "custom");
  if (blocked) return blocked;

  return withSessionBusyHandling(async () => {
    const sessionId = await getSessionId();
    const state = await loadSession(sessionId);
    if (state.customBills.length >= MAX_ACTIVE_VISITOR_BILLS) {
      return jsonError(
        409,
        "too-many-bills",
        `You can have up to ${MAX_ACTIVE_VISITOR_BILLS} of your own bills at a time. Each one is removed an hour after you add it, or choose "Start over" to clear them now.`,
      );
    }

    const id = newVisitorBillId();
    const receivedAt = new Date().toISOString();
    const isMultipart = (req.headers.get("content-type") ?? "").toLowerCase().startsWith("multipart/form-data");
    const made = isMultipart ? await billFromPdfUpload(req, id, receivedAt) : await billFromScamForm(req, id, receivedAt);
    if ("error" in made) return made.error;

    const store = getStore();
    await store.putCustomBill(sessionId, made.bill, VISITOR_BILL_TTL_SEC);
    const ref = customBillRefFor(made.bill, made.source);
    const saved = await store.updateSession(sessionId, (current) => addVisitorBillToSession(current, ref));
    return jsonResponse({ item: inboxItemFromCustomBillRef(ref), view: await buildViewForSession(saved) });
  });
}

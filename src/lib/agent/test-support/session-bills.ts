/**
 * TEST SUPPORT ONLY. Builds bills a visitor could add (an emailed invoice, or a PDF dropped
 * straight into the app) and checks them one after another in ONE session, the way the check
 * route does: runBill() with every draft already in the session, then applyBillRunToSession().
 * Offline (scripted models), so it never touches the network.
 */
import type { ExtractedBill, IncomingBill, PaymentDraft, RunBillResult, SessionState } from "@/lib/domain/types";
import { emptySession } from "@/lib/platform/store";
import { extractionForInvoice, makeInvoiceLine, type InvoiceDocument } from "@/lib/seed/invoice-document";
import { encodePdfBase64, renderInvoicePdf } from "@/lib/seed/invoice-pdf";
import { applyBillRunToSession } from "@/lib/ui/session-updates";
import { runBill } from "../pipeline";

export const SESSION_TEST_NOW = new Date("2026-12-14T15:00:00.000Z");

export interface TestInvoiceSpec {
  id: string;
  supplierName: string;
  invoiceNumber: string | null;
  poNumber: string | null;
  lines: { description: string; quantity: number; unit: string; unitPriceCents: number }[];
  /** The address the email came from; null for a PDF dropped straight into the app. */
  fromAddress: string | null;
  /** Plain-text email body (only used when there is an email). */
  message?: string;
  /** Overrides for the extraction the offline extractor returns (it otherwise matches the PDF). */
  extraction?: Partial<ExtractedBill>;
}

/** An invoice PDF rendered by our own template, with the ground-truth extraction as `offlineExtraction`. */
export async function makeTestInvoiceBill(spec: TestInvoiceSpec): Promise<IncomingBill> {
  const lines = spec.lines.map((line) => makeInvoiceLine(line.description, line.quantity, line.unit, line.unitPriceCents));
  const totalCents = lines.reduce((sum, line) => sum + line.amountCents, 0);
  const doc: InvoiceDocument = {
    layout: "classic",
    accentHex: "#1f3a5f",
    supplier: { name: spec.supplierName, tagline: null, addressLines: [], phone: null, email: spec.fromAddress },
    title: "INVOICE",
    labels: { number: "Invoice no.", date: "Date", due: "Due date", po: "PO" },
    invoiceNumber: spec.invoiceNumber,
    dateStyle: "us",
    invoiceDate: "2026-12-12",
    dueDate: "2027-01-11",
    poNumber: spec.poNumber,
    meta: [],
    billTo: ["Kettle Creek Heating & Air", "Attn: Accounts Payable"],
    shipTo: null,
    lines,
    subtotalCents: null,
    tax: null,
    totalLabel: "Amount due",
    totalCents,
    remit: null,
    notices: [],
    footerLines: [],
    hiddenText: null,
    metadata: { title: `Invoice ${spec.invoiceNumber ?? ""}`, author: spec.supplierName, createdOn: "2026-12-12" },
  };
  const pdfBytes = await renderInvoicePdf(doc);
  const extraction = { ...extractionForInvoice(doc, { flags: {}, evidence: [] }), ...spec.extraction };
  return {
    id: spec.id,
    source: spec.fromAddress ? "custom-form" : "custom-pdf",
    receivedAt: "2026-12-14T09:00:00.000Z",
    email: spec.fromAddress
      ? { fromAddress: spec.fromAddress, fromName: spec.supplierName, subject: `Invoice ${spec.invoiceNumber ?? ""}`.trim(), html: null, text: spec.message ?? "Invoice attached." }
      : null,
    attachment: { filename: `${spec.id}.pdf`, pdfBase64: encodePdfBase64(pdfBytes), sizeBytes: pdfBytes.length },
    offlineExtraction: extraction,
  };
}

export function emptyTestSession(): SessionState {
  return emptySession("sess-same-bill-twice", SESSION_TEST_NOW.toISOString());
}

/** Runs one bill against the session's current drafts, like POST /api/check (without saving). */
export function runBillInSession(state: SessionState, bill: IncomingBill): Promise<RunBillResult> {
  return runBill({ sessionId: state.id, bill, offline: true, existingDrafts: state.drafts, now: () => SESSION_TEST_NOW });
}

/** Runs one bill and saves the result into the session, like POST /api/check. */
export async function checkBillInSession(state: SessionState, bill: IncomingBill): Promise<{ state: SessionState; result: RunBillResult }> {
  const result = await runBillInSession(state, bill);
  return { state: applyBillRunToSession(state, result), result };
}

/** The owner signs every waiting payment (sandbox "scheduled"). */
export function scheduleEveryDraft(state: SessionState): SessionState {
  return {
    ...state,
    drafts: state.drafts.map((draft): PaymentDraft => (draft.status === "awaiting-signature" ? { ...draft, status: "scheduled" } : draft)),
  };
}

export function draftsForBill(state: SessionState, billId: string): PaymentDraft[] {
  return state.drafts.filter((draft) => draft.billId === billId && draft.status !== "rejected");
}

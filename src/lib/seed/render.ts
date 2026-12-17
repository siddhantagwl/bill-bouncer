/**
 * Turns visitor input into an IncomingBill using OUR templates (no visitor HTML is ever rendered).
 * OWNER: seed module.
 */
import type { IncomingBill, ScamFormFields } from "@/lib/domain/types";

const notImplemented = (name: string): never => {
  throw new Error(`not implemented: seed.render.${name}`);
};

/** Pre-filled "Try to scam it" form: a boss-urgency + new-bank-account scam against Harbor Mechanical. */
export function defaultScamFormFields(): ScamFormFields {
  return notImplemented("defaultScamFormFields");
}

/**
 * Renders the form into an email (escaped plain-text fields in our HTML template; the hidden note
 * as white 1px text) plus a matching invoice PDF (pdf-lib). Sets `offlineExtraction`.
 * Throws a user-facing Error on invalid input (length caps: 200 chars per field, 1,000 for message).
 */
export async function renderScamFormBill(_fields: ScamFormFields, _opts: { id: string; receivedAt: string }): Promise<IncomingBill> {
  return notImplemented("renderScamFormBill");
}

/** Wraps an uploaded PDF (already size-checked by the route) as a bill with no email. */
export function wrapUploadedPdf(_bytes: Uint8Array, _opts: { id: string; filename: string; receivedAt: string }): IncomingBill {
  return notImplemented("wrapUploadedPdf");
}

/**
 * Deterministic intake: reads the email and PDF, finds hidden text, links, account numbers and
 * money amounts. No model, no network. OWNER: checks module.
 */
import type { IncomingBill, IntakeResult } from "@/lib/domain/types";

export interface IntakeOptions {
  /** Default 1 MB. Larger PDFs -> needsPerson 'too-large'. */
  maxPdfBytes?: number;
  /** Default 5,000 ms. Parse timeout -> needsPerson 'unreadable-pdf'. */
  timeoutMs?: number;
}

export async function intakeBill(_bill: IncomingBill, _opts?: IntakeOptions): Promise<IntakeResult> {
  throw new Error("not implemented: intake.intakeBill");
}

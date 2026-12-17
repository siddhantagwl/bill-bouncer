/**
 * Simulated call-back to the supplier at the number ON FILE (never a number taken from the bill).
 * Scripted outcomes. OWNER: agent module.
 */
import type { CallOutcome, IncomingBill, SessionState } from "@/lib/domain/types";

export function callSupplier(
  _state: SessionState,
  _bill: IncomingBill,
  _now: string,
): { state: SessionState; outcome: CallOutcome } {
  throw new Error("not implemented: payments.callSupplier");
}

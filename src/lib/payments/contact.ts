/**
 * Who to contact about a bill: always a supplier ON FILE, never a name, number or address taken
 * from the bill. Shared by the agent's confirmation tool and the simulated call-back.
 * OWNER: agent module.
 */
import type { IntakeResult, Vendor } from "@/lib/domain/types";
import { checkSender } from "@/lib/checks";
import { getVendor } from "@/lib/seed";
import { lookupVendor } from "@/lib/seed/queries";

export interface SupplierContactLookup {
  /** The supplier we'd pay (CheckReport.vendorId), if any. */
  vendorId: string | null;
  sender: IntakeResult["sender"];
  /** The supplier name printed on the bill (from the extraction), used only to find a record on file. */
  printedVendorName: string | null;
}

export interface SupplierOnFileToContact {
  vendor: Vendor;
  /** 'payee' = the bill is really from them; 'imitated' = the bill pretends to be from them. */
  relation: "payee" | "imitated";
}

/** checkSender() only reads the sender; this gives it a minimal intake to read. */
function intakeWithOnlySender(sender: IntakeResult["sender"]): IntakeResult {
  return { billId: "", sender, visibleText: "", pdf: null, hiddenText: [], links: [], accounts: [], moneyAmountsCents: [], needsPerson: null };
}

/**
 * The payee when the bill is really from a supplier; otherwise the supplier a lookalike sender
 * imitates, or the supplier on file whose name the bill uses. Null when nobody on file fits.
 */
export function findSupplierOnFileToContact(input: SupplierContactLookup): SupplierOnFileToContact | null {
  if (input.vendorId) {
    const payee = getVendor(input.vendorId);
    if (payee) return { vendor: payee, relation: "payee" };
  }
  const sender = checkSender(intakeWithOnlySender(input.sender));
  if (sender.kind === "exact" && sender.vendorId) {
    const payee = getVendor(sender.vendorId);
    if (payee) return { vendor: payee, relation: "payee" };
  }
  if (sender.kind === "lookalike" && sender.vendorId) {
    const imitated = getVendor(sender.vendorId);
    if (imitated) return { vendor: imitated, relation: "imitated" };
  }
  const name = input.printedVendorName?.trim();
  if (name) {
    const named = lookupVendor({ name })?.vendor ?? null;
    // A bill with no email that names a supplier is treated as theirs (as the check engine does).
    if (named) return { vendor: named, relation: input.sender ? "imitated" : "payee" };
  }
  return null;
}

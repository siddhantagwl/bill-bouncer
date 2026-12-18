/**
 * Which supplier a bill is from, for payment and for context.
 */
import type { ExtractedBill, Vendor } from "@/lib/domain/types";
import { getVendor } from "@/lib/seed";
import { lookupVendor } from "@/lib/seed/queries";
import type { SenderVerdict } from "./sender";
import type { VendorResolution } from "./types";

function findVendorByPrintedName(extracted: ExtractedBill | null): Vendor | null {
  const name = extracted?.vendorName.trim();
  return name ? (lookupVendor({ name })?.vendor ?? null) : null;
}

/**
 * - Sender's address is a supplier's -> that supplier is the payee.
 * - No email (a PDF dropped in) -> the supplier named on the bill, matched by normalized name.
 * - Lookalike sender -> NO payee. A lookalike must never resolve to the real supplier for payment
 *   (its "new bank details" would otherwise be compared with, and drafted against, the real
 *   supplier). The imitated supplier is kept only as `claimed`, to name it in the details.
 * - Unknown address -> no payee; a supplier named on the bill is kept as `claimed` for context.
 */
export function resolveBillVendor(sender: SenderVerdict, extracted: ExtractedBill | null): VendorResolution {
  switch (sender.kind) {
    case "exact": {
      const payee = sender.vendorId ? getVendor(sender.vendorId) : null;
      return { payee, claimed: payee, how: payee ? "sender-domain" : "unknown" };
    }
    case "none": {
      const payee = findVendorByPrintedName(extracted);
      return { payee, claimed: payee, how: payee ? "name-without-email" : "unknown" };
    }
    case "lookalike": {
      const imitated = (sender.vendorId ? getVendor(sender.vendorId) : null) ?? findVendorByPrintedName(extracted);
      return { payee: null, claimed: imitated, how: "lookalike" };
    }
    case "unknown": {
      const claimed = findVendorByPrintedName(extracted);
      return { payee: null, claimed, how: claimed ? "claimed-name" : "unknown" };
    }
  }
}

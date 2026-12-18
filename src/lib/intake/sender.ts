/**
 * Parses the sender of a bill's email: address, lowercased domain and display name.
 */
import type { IncomingBill, IntakeResult } from "@/lib/domain/types";
import { capTextWithEllipsis, collapseToOneLine } from "./text";

const MAX_DISPLAY_NAME_CHARS = 120;
const MAX_ADDRESS_CHARS = 254;

/**
 * 'ar@HarborMech.example' -> { address: 'ar@harbormech.example', domain: 'harbormech.example' }.
 * Accepts 'Name <addr>' too. An address without '@' keeps an empty domain (the sender check
 * reports it as an address we can't read). No email -> null.
 */
export function parseEmailSender(email: IncomingBill["email"]): IntakeResult["sender"] {
  if (!email) return null;
  const rawAddress = email.fromAddress.trim();
  const bracketed = rawAddress.match(/<([^<>]*)>/);
  const address = (bracketed ? bracketed[1] : rawAddress).trim().replace(/^mailto:/i, "").slice(0, MAX_ADDRESS_CHARS);

  const at = address.lastIndexOf("@");
  const localPart = at >= 0 ? address.slice(0, at) : address;
  const domain =
    at >= 0
      ? address
          .slice(at + 1)
          .replace(/[\s\]\[]/g, "")
          .replace(/\.+$/, "")
          .toLowerCase()
      : "";

  return {
    address: at >= 0 ? `${localPart}@${domain}` : address,
    domain,
    displayName: capTextWithEllipsis(collapseToOneLine(email.fromName), MAX_DISPLAY_NAME_CHARS),
  };
}

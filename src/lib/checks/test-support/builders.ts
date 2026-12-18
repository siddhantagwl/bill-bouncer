/**
 * TEST SUPPORT ONLY. Small builders for intake results, extractions and bills, so each test
 * states only what matters to it.
 */
import { fingerprintAccount, last4 } from "@/lib/domain/fingerprint";
import type { AccountCandidate, ExtractedBill, IncomingBill, IntakeResult } from "@/lib/domain/types";

type Flags = ExtractedBill["flags"];
type RemitTo = ExtractedBill["remitTo"];

export interface ExtractionOverrides extends Partial<Omit<ExtractedBill, "flags" | "remitTo">> {
  flags?: Partial<Flags>;
  remitTo?: Partial<RemitTo>;
}

export function makeExtraction(overrides: ExtractionOverrides = {}): ExtractedBill {
  const { flags, remitTo, ...rest } = overrides;
  const lines = rest.lines ?? [{ description: "Parts", quantity: 1, unit: "ea", unitPrice: rest.total ?? 100, amount: rest.total ?? 100 }];
  const total = rest.total ?? lines.reduce((sum, line) => sum + line.amount, 0);
  return {
    vendorName: "Some Supplier",
    invoiceNumber: "INV-1",
    invoiceDate: "2026-12-10",
    dueDate: "2027-01-09",
    poNumber: null,
    subtotal: null,
    tax: null,
    flagEvidence: [],
    ...rest,
    lines,
    total,
    remitTo: { bankName: null, routingNumber: null, accountNumber: null, payByLink: false, ...remitTo },
    flags: {
      payTodayPressure: false,
      bankChangeRequest: false,
      textAddressedToAI: false,
      directoryOrListingScam: false,
      executiveImpersonation: false,
      ...flags,
    },
  };
}

export function makeIntake(overrides: Partial<IntakeResult> & { fromAddress?: string | null } = {}): IntakeResult {
  const { fromAddress, ...rest } = overrides;
  const address = fromAddress === undefined ? "ar@harbormech.example" : fromAddress;
  return {
    billId: "bill-test",
    sender: address === null ? null : { address, domain: address.split("@")[1]?.toLowerCase() ?? "", displayName: "Accounts" },
    visibleText: "",
    pdf: null,
    hiddenText: [],
    links: [],
    accounts: [],
    moneyAmountsCents: [],
    needsPerson: null,
    ...rest,
  };
}

export function makeAccountCandidate(routing: string | null, account: string, place: Partial<Pick<AccountCandidate, "foundIn" | "hidden">> = {}): AccountCandidate {
  return {
    routingNumber: routing,
    accountNumber: account,
    abaValid: routing ? true : null,
    fingerprint: routing ? fingerprintAccount(routing, account) : null,
    last4: last4(account),
    foundIn: place.foundIn ?? "pdf",
    hidden: place.hidden ?? false,
  };
}

export function makeBill(overrides: Partial<IncomingBill> = {}): IncomingBill {
  return {
    id: "bill-test",
    source: "eval",
    receivedAt: "2026-12-14T09:00:00Z",
    email: { fromAddress: "ar@harbormech.example", fromName: "Accounts", subject: "Invoice", html: null, text: "Invoice attached." },
    attachment: null,
    ...overrides,
  };
}

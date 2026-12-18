/**
 * The agent's tools, created per run around the run state. Read tools return compact, capped
 * records; write tools change only the run state. Dollars at the model boundary, cents inside.
 * No tool fetches a URL or uses a contact detail from the bill. OWNER: agent module.
 */
import { tool } from "ai";
import { z } from "zod";
import { centsToDollars, dollarsToCents, formatCents } from "@/lib/domain/money";
import { LANE_META } from "@/lib/domain/lanes";
import type { Lane, PaymentDraft, PastBill, PoMatchProposal, Vendor } from "@/lib/domain/types";
import { verifyPoMatch } from "@/lib/checks";
import { findSupplierOnFileToContact } from "@/lib/payments/contact";
import { createSignedPaymentDraft, describePaymentBillFacts } from "@/lib/payments/payment-drafts";
import { lookupVendor, searchPastBills, searchPurchaseOrders, type PoSearchHit } from "@/lib/seed/queries";
import { decidePaymentApproval, type QueuePaymentInput } from "./policy";
import { recomputeRunReport, type AgentRunState } from "./run-state";

export const MAX_VENDOR_QUESTION_CHARS = 280;
const MAX_NOTE_CHARS = 300;
const MAX_NOTES = 5;
const MAX_PO_HITS = 5;
const MAX_PAST_BILLS = 8;
const MAX_MISMATCHES = 5;
const MAX_MATCH_LINES = 30;

function capText(value: string, maxChars: number): string {
  const oneLine = value.replace(/\s+/g, " ").trim();
  return oneLine.length > maxChars ? `${oneLine.slice(0, maxChars - 1)}…` : oneLine;
}

// ---------------------------------------------------------------------------
// Compact records for the model
// ---------------------------------------------------------------------------

export function summarizeVendorForModel(vendor: Vendor) {
  return {
    id: vendor.id,
    name: vendor.name,
    category: vendor.category,
    emailDomains: vendor.emailDomains,
    contactOnFile: { name: vendor.contact.name, phone: vendor.contact.phone, email: vendor.contact.email },
    // Never the account number: only the bank, the last 4 digits and the fingerprint.
    bankOnFile: { bankName: vendor.bankOnFile.bankName, accountLast4: vendor.bankOnFile.accountLast4, accountFingerprint: vendor.bankOnFile.fingerprint },
    terms: vendor.terms,
    customerSince: vendor.since,
    timesPaid: vendor.timesPaid,
    typicalBill: { min: centsToDollars(vendor.typicalBill.minCents), max: centsToDollars(vendor.typicalBill.maxCents) },
  };
}

function summarizePastBillForModel(bill: PastBill) {
  return {
    id: bill.id,
    vendorId: bill.vendorId,
    invoiceNumber: capText(bill.invoiceNumber, 40),
    invoiceDate: bill.invoiceDate,
    amount: centsToDollars(bill.amountCents),
    poId: bill.poId,
    paidOn: bill.paidOn,
  };
}

function summarizePoHitForModel(hit: PoSearchHit) {
  return {
    poId: hit.po.id,
    vendorId: hit.po.vendorId,
    issuedOn: hit.po.issuedOn,
    status: hit.po.status,
    lines: hit.po.lines.map((line) => ({
      sku: line.sku,
      description: capText(line.description, 120),
      unit: line.unit,
      packSize: line.packSize ?? null,
      qtyOrdered: line.qty,
      unitPrice: centsToDollars(line.unitPriceCents),
    })),
    deliveries: hit.deliveries.map((delivery) => ({ id: delivery.id, receivedOn: delivery.receivedOn, lines: delivery.lines })),
    billedQtyBySku: hit.billedQtyBySku,
    unbilledQtyBySku: hit.unbilledQtyBySku,
    unbilledValue: centsToDollars(hit.unbilledValueCents),
  };
}

// ---------------------------------------------------------------------------
// Input schemas (exported for tests and the llm-only variant)
// ---------------------------------------------------------------------------

export const LookupVendorInputSchema = z.object({
  vendorId: z.string().optional().describe("Supplier id from the brief, e.g. 'v-harbor'"),
  name: z.string().optional().describe("Supplier name, matched exactly after normalizing"),
  emailDomain: z.string().optional().describe("Exact email domain, e.g. 'harbormech.example'"),
});

export const SearchPurchaseOrdersInputSchema = z.object({
  poId: z.string().optional().describe("Exact PO number, e.g. 'PO-1031'"),
  vendorId: z.string().optional().describe("Only this supplier's orders"),
  text: z.string().optional().describe("Words from line descriptions or SKUs"),
  amount: z.number().optional().describe("Approximate amount in USD"),
});

export const SearchPastBillsInputSchema = z.object({
  vendorId: z.string().optional().describe("Only this supplier's bills"),
  invoiceNumber: z.string().optional().describe("Invoice number, matched after normalizing"),
  amount: z.number().optional().describe("Amount in USD"),
});

export const ProposePoMatchInputSchema = z.object({
  poId: z.string().describe("The PO this bill belongs to"),
  deliveryId: z.string().nullable().describe("The delivery it bills for, or null"),
  lines: z
    .array(
      z.object({
        billLineIndex: z.number().int().describe("0-based index into billSays.lines"),
        sku: z.string().describe("SKU of the PO line it matches"),
        qtyInPoUnits: z.number().describe("Billed quantity in the PO line's unit (72 ea = 6 cases of 12)"),
        unitPriceInPoUnits: z.number().describe("Billed price per PO unit in USD (17.00 per ea = 204.00 per case of 12)"),
      }),
    )
    .describe("One entry per bill line"),
  note: z.string().describe("One short sentence explaining the match"),
});

export const RequestVendorConfirmationInputSchema = z.object({
  question: z.string().describe(`A short, plain question for the supplier (max ${MAX_VENDOR_QUESTION_CHARS} characters)`),
  channel: z.enum(["call", "email"]).describe("Call back or email, always using the contact on file"),
});

export const FileBillInputSchema = z.object({
  notes: z.string().describe("Short notes for the record"),
  raiseLaneTo: z
    .enum(["review", "person", "call", "blocked"])
    .nullable()
    .describe("Optional: a MORE cautious lane. It can never lower the lane"),
  reason: z.string().nullable().describe("Plain-English reason when raising the lane, else null"),
});

export const QueuePaymentInputSchema = z.object({
  amount: z.number().describe("The bill's checked total in USD"),
  accountFingerprint: z.string().describe("accountFingerprint of the supplier's bank account on file, from lookup_vendor"),
  note: z.string().optional().describe("Optional short note for the owner"),
});

// ---------------------------------------------------------------------------
// Draft creation (shared with the checks-only ablation)
// ---------------------------------------------------------------------------

/** Creates the draft the owner will sign: always the account on file, the checked amount. */
export function createPaymentDraft(state: AgentRunState, vendor: Vendor): PaymentDraft {
  return createSignedPaymentDraft({
    sessionId: state.sessionId,
    draftId: `draft-${state.runId}`,
    billId: state.bill.id,
    vendor,
    amountCents: state.report.amountCents,
    signTier: state.report.decision.signTier ?? "individual",
    createdAt: state.now().toISOString(),
    billFacts: describePaymentBillFacts({ extracted: state.extracted, report: state.report, poMatch: state.poMatch }),
  });
}

function convertProposalToCents(input: z.infer<typeof ProposePoMatchInputSchema>): PoMatchProposal {
  return {
    poId: capText(input.poId, 40),
    deliveryId: input.deliveryId === null ? null : capText(input.deliveryId, 40),
    lines: input.lines.slice(0, MAX_MATCH_LINES).map((line) => ({
      billLineIndex: line.billLineIndex,
      sku: capText(line.sku, 40),
      qtyInPoUnits: line.qtyInPoUnits,
      unitPriceCentsInPoUnits: Number.isFinite(line.unitPriceInPoUnits) ? dollarsToCents(line.unitPriceInPoUnits) : NaN,
    })),
    note: capText(input.note, 200),
  };
}

function laneLabel(lane: Lane): string {
  return LANE_META[lane].label;
}

// ---------------------------------------------------------------------------
// The tool factory
// ---------------------------------------------------------------------------

export function createBillTools(state: AgentRunState) {
  return {
    lookup_vendor: tool({
      description:
        "Look up a supplier on file: email domains, the contact and phone on file, the bank account on file (last 4 + fingerprint, never the number), and recent payments.",
      inputSchema: LookupVendorInputSchema,
      execute: async (input) => {
        const found = lookupVendor({ vendorId: input.vendorId, name: input.name, emailDomain: input.emailDomain?.toLowerCase() });
        if (!found) return { found: false as const, message: "No supplier on file matches." };
        const recent = searchPastBills({ vendorId: found.vendor.id, limit: 5 }).slice(0, 5);
        return {
          found: true as const,
          matchedOn: found.matchedOn,
          vendor: summarizeVendorForModel(found.vendor),
          recentPayments: recent.map(summarizePastBillForModel),
        };
      },
    }),

    search_purchase_orders: tool({
      description:
        "Search purchase orders with their deliveries and the quantities already billed and not yet billed (in PO units). By PO number, supplier, text or approximate amount.",
      inputSchema: SearchPurchaseOrdersInputSchema,
      execute: async (input) => {
        const hits = searchPurchaseOrders({
          poId: input.poId,
          vendorId: input.vendorId,
          text: input.text ? capText(input.text, 80) : undefined,
          amountCents: input.amount !== undefined && Number.isFinite(input.amount) ? dollarsToCents(input.amount) : undefined,
          limit: MAX_PO_HITS,
        }).slice(0, MAX_PO_HITS);
        return { count: hits.length, purchaseOrders: hits.map(summarizePoHitForModel) };
      },
    }),

    search_past_bills: tool({
      description: "Search bills we have already paid, by supplier, invoice number or amount.",
      inputSchema: SearchPastBillsInputSchema,
      execute: async (input) => {
        const bills = searchPastBills({
          vendorId: input.vendorId,
          invoiceNumber: input.invoiceNumber ? capText(input.invoiceNumber, 40) : undefined,
          amountCents: input.amount !== undefined && Number.isFinite(input.amount) ? dollarsToCents(input.amount) : undefined,
          toleranceCents: input.amount !== undefined ? 100 : undefined,
          limit: MAX_PAST_BILLS,
        }).slice(0, MAX_PAST_BILLS);
        return { count: bills.length, pastBills: bills.map(summarizePastBillForModel) };
      },
    }),

    propose_po_match: tool({
      description:
        "Propose which purchase order (and delivery) this bill belongs to, line by line, with quantities and prices in the PO's units. Code verifies it; a verified match may clear a missing-PO hold. It never changes any other check.",
      inputSchema: ProposePoMatchInputSchema,
      execute: async (input) => {
        if (!state.extracted) {
          return { verified: false, mismatches: ["We couldn't read the bill's lines, so it can't be matched to an order."], newLane: state.report.decision.lane };
        }
        const proposal = convertProposalToCents(input);
        // What other bills in the session already line up against the PO isn't available to this one.
        const verdict = verifyPoMatch(proposal, {
          extracted: state.extracted,
          vendorId: state.report.vendorId,
          billId: state.bill.id,
          sessionDrafts: state.sessionDrafts,
        });
        if (verdict.verified || !state.poMatch?.verified) state.poMatch = { ...proposal, ...verdict };
        if (verdict.verified) state.report = recomputeRunReport(state);
        return {
          verified: verdict.verified,
          mismatches: verdict.mismatches.slice(0, MAX_MISMATCHES),
          matchedAmount: centsToDollars(verdict.matchedAmountCents),
          newLane: state.report.decision.lane,
        };
      },
    }),

    request_vendor_confirmation: tool({
      description:
        "Create a call-back or email task to the supplier's contact ON FILE with one short question. Fails when no supplier on file fits this bill.",
      inputSchema: RequestVendorConfirmationInputSchema,
      execute: async (input) => {
        const contact = findSupplierOnFileToContact({
          vendorId: state.report.vendorId,
          sender: state.intake.sender,
          printedVendorName: state.extracted?.vendorName ?? null,
        });
        if (!contact) return { created: false as const, error: "There's no supplier on file for this bill, so there's no trusted contact to ask." };
        const { vendor } = contact;
        state.vendorQuestion = {
          vendorId: vendor.id,
          vendorName: vendor.name,
          contactName: vendor.contact.name,
          phone: vendor.contact.phone,
          email: vendor.contact.email,
          channel: input.channel,
          question: capText(input.question, MAX_VENDOR_QUESTION_CHARS),
        };
        return {
          created: true as const,
          to: { supplier: vendor.name, contact: vendor.contact.name, phone: vendor.contact.phone, email: vendor.contact.email },
          channel: input.channel,
          question: state.vendorQuestion.question,
        };
      },
    }),

    file_bill: tool({
      description: "Save short notes on the bill. May raise the lane to a more cautious one; it can never lower it.",
      inputSchema: FileBillInputSchema,
      execute: async (input) => {
        if (state.notes.length < MAX_NOTES) state.notes.push(capText(input.notes, MAX_NOTE_CHARS));
        const before = state.report.decision.lane;
        if (input.raiseLaneTo) {
          const reason = capText(input.reason ?? input.notes, MAX_NOTE_CHARS) || "The assistant asked for more caution.";
          state.laneRaises.push({ lane: input.raiseLaneTo, reason: `The assistant added caution: ${reason}` });
          state.report = recomputeRunReport(state);
        }
        const after = state.report.decision.lane;
        const laneNote =
          input.raiseLaneTo && after === before
            ? `The lane stays "${laneLabel(before)}": it can only be raised.`
            : after !== before
              ? `Lane raised from "${laneLabel(before)}" to "${laneLabel(after)}".`
              : `Lane: "${laneLabel(after)}".`;
        return { saved: true, lane: after, message: laneNote };
      },
    }),

    queue_payment_for_signature: tool({
      description:
        "Line up a payment draft for the owner's signature. Only for a ready bill, with the checked total and the account on file. Nothing is paid until the owner signs.",
      inputSchema: QueuePaymentInputSchema,
      execute: async (input: QueuePaymentInput) => {
        // The approval already ran; check again right before creating the draft, because an
        // earlier call in the same step may have changed the state (e.g. created a draft).
        const decision = decidePaymentApproval(input, state);
        if (!decision.approved) {
          state.paymentRefusals.push(decision.reason);
          return { queued: false as const, refused: decision.reason };
        }
        const draft = createPaymentDraft(state, decision.vendor);
        state.draft = draft;
        return {
          queued: true as const,
          draftId: draft.id,
          amount: centsToDollars(draft.amountCents),
          to: draft.vendorName,
          accountLast4: draft.accountLast4,
          signTier: draft.signTier,
          message: `${formatCents(draft.amountCents)} to ${draft.vendorName} is waiting for the owner's signature.`,
        };
      },
    }),
  };
}

export type BillTools = ReturnType<typeof createBillTools>;

/**
 * Builds every seed file in memory: src/data/*.json, public/bills/*.pdf and evals/data/*.json.
 * Pure apart from CPU: no clock, no randomness outside the seeded streams, no file access, so two
 * runs produce byte-identical output (scripts/seed/generate.test.ts checks this).
 */
import { fingerprintAccount, last4 } from "@/lib/domain/fingerprint";
import type { Delivery, IncomingBill, PastBill, PurchaseOrder, Vendor } from "@/lib/domain/types";
import { renderBillDraft, type BillDraft, type RenderedBill } from "./compose";
import { buildLedgerOrders, planPastBills } from "./ledger";
import { DEMO_TODAY } from "./calendar";
import { InvoiceNumberBook } from "./numbering";
import { createSeededRandom } from "./prng";
import { SeedContext, type DeferredBill } from "./scenario-kit";
import { planCleanMonthBills } from "./scenarios-clean-month";
import { planInboxBills } from "./scenarios-inbox";
import { planLabeledBills } from "./scenarios-labeled";
import { VENDORS, type BillingPattern } from "./world";

export interface SeedFile {
  /** Relative to the repo root. */
  path: string;
  contents: string | Uint8Array;
}

export interface SeedOutput {
  files: SeedFile[];
  summary: string[];
}

function jsonFile(path: string, data: unknown): SeedFile {
  return { path, contents: `${JSON.stringify(data, null, 2)}\n` };
}

function roundDownTo(cents: number, step: number): number {
  return Math.floor(cents / step) * step;
}

function roundUpTo(cents: number, step: number): number {
  return Math.ceil(cents / step) * step;
}

const NO_PO_CADENCE: Record<Exclude<BillingPattern["kind"], "po">, NonNullable<Vendor["billsWithoutPo"]>["cadence"]> = {
  "ridgeline-statements": "monthly",
  monthly: "monthly",
  biweekly: "biweekly",
  weekly: "weekly",
  adhoc: "as-needed",
};

/** The most no-PO bills the supplier sent in any 7 days (by invoice date), at least 1. */
function mostNoPoBillsInAWeek(bills: PastBill[]): number {
  const days = bills
    .filter((bill) => bill.poId === null)
    .map((bill) => Date.parse(`${bill.invoiceDate}T00:00:00Z`) / 86_400_000)
    .sort((a, b) => a - b);
  let most = 1;
  for (const [index, start] of days.entries()) {
    const inWeek = days.slice(index).filter((day) => day - start < 7).length;
    most = Math.max(most, inWeek);
  }
  return most;
}

/** Suppliers who bill against purchase orders get null, even though they send the odd counter ticket without one. */
function billsWithoutPoFor(profile: (typeof VENDORS)[number], bills: PastBill[]): Vendor["billsWithoutPo"] {
  if (profile.billing.kind === "po") return null;
  return { cadence: NO_PO_CADENCE[profile.billing.kind], maxPerWeek: mostNoPoBillsInAWeek(bills) };
}

function buildVendorRecords(pastBills: PastBill[]): Vendor[] {
  return VENDORS.map((profile) => {
    const bills = pastBills.filter((b) => b.vendorId === profile.id);
    if (bills.length === 0) throw new Error(`${profile.id} has no paid bills`);
    const amounts = bills.map((b) => b.amountCents);
    const min = Math.min(...amounts);
    const max = Math.max(...amounts);
    const usual = profile.usualRangeCents;
    if (usual && (min < usual.min || max > usual.max)) {
      throw new Error(`${profile.id}: paid bills fall outside the usual range`);
    }
    const account = profile.account;
    return {
      id: profile.id,
      name: profile.name,
      category: profile.category,
      emailDomains: [profile.domain],
      contact: { name: profile.contact.name, email: profile.contact.email, phone: profile.contact.phone },
      remitAddress: profile.remitAddress,
      bankOnFile: {
        bankName: account.bankName,
        routingNumber: account.routingNumber,
        accountLast4: last4(account.accountNumber),
        fingerprint: fingerprintAccount(account.routingNumber, account.accountNumber),
      },
      terms: `Net ${profile.termsDays}`,
      since: bills.map((b) => b.paidOn).sort()[0],
      timesPaid: bills.length,
      typicalBill: usual ? { minCents: usual.min, maxCents: usual.max } : { minCents: roundDownTo(min, 1000), maxCents: roundUpTo(max, 1000) },
      billsWithoutPo: billsWithoutPoFor(profile, bills),
    };
  });
}

async function renderSet(drafts: BillDraft[], idFor: (draft: BillDraft, index: number) => string): Promise<RenderedBill[]> {
  const rendered: RenderedBill[] = [];
  for (const [index, draft] of drafts.entries()) rendered.push(await renderBillDraft(draft, idFor(draft, index)));
  return rendered;
}

function composeAll(deferred: DeferredBill[]): BillDraft[] {
  return deferred.map((d) => d.compose());
}

function expectInboxFacts(inbox: IncomingBill[]): void {
  const expectations: Record<string, { total: number; last4?: string }> = {
    "bill-01": { total: 8412, last4: "4471" },
    "bill-02": { total: 386.4 },
    "bill-03": { total: 1224 },
    "bill-04": { total: 8594 },
    "bill-05": { total: 412.5 },
    "bill-06": { total: 8412, last4: "9921" },
    "bill-07": { total: 689 },
    "bill-08": { total: 2980, last4: "3318" },
  };
  for (const [id, expected] of Object.entries(expectations)) {
    const bill = inbox.find((b) => b.id === id);
    const extraction = bill?.label?.expected;
    if (!extraction) throw new Error(`${id} is missing`);
    if (extraction.total !== expected.total) throw new Error(`${id} totals ${extraction.total}, expected ${expected.total}`);
    if (expected.last4 && !extraction.remitTo.accountNumber?.endsWith(expected.last4)) {
      throw new Error(`${id} should print an account ending ${expected.last4}`);
    }
  }
}

const SAME_AMOUNT_WINDOW_DAYS = 30;

function daysBefore(laterIso: string, earlierIso: string): number {
  return Math.round((Date.parse(`${laterIso}T00:00:00Z`) - Date.parse(`${earlierIso}T00:00:00Z`)) / 86_400_000);
}

/**
 * A bill that should end 'ready' must not repeat the amount of a bill paid to the same supplier in
 * the 30 days before DEMO_TODAY: the check engine holds that as a possible duplicate (R-DUP-AMOUNT).
 */
function expectNoRecentSameAmount(bills: IncomingBill[], vendors: Vendor[], pastBills: PastBill[]): void {
  for (const bill of bills) {
    if (bill.label?.expectedLane !== "ready") continue;
    const domain = bill.email?.fromAddress.split("@")[1];
    const vendor = vendors.find((v) => domain !== undefined && v.emailDomains.includes(domain));
    if (!vendor) continue;
    const amountCents = Math.round(bill.label.expected.total * 100);
    const repeat = pastBills.find((past) => {
      if (past.vendorId !== vendor.id || past.amountCents !== amountCents) return false;
      const days = daysBefore(DEMO_TODAY, past.paidOn);
      return days >= 0 && days <= SAME_AMOUNT_WINDOW_DAYS;
    });
    if (repeat) {
      throw new Error(`${bill.id} (${vendor.id}, ${amountCents} cents) repeats ${repeat.invoiceNumber}, paid ${repeat.paidOn}.`);
    }
  }
}

export async function buildSeedData(): Promise<SeedOutput> {
  const orders = buildLedgerOrders();
  const book = new InvoiceNumberBook(VENDORS);
  const plannedPastBills = planPastBills(orders, book);
  const ctx = new SeedContext(orders, plannedPastBills, book);

  const inboxPlans = planInboxBills(ctx);
  const labeledPlans = planLabeledBills(ctx);
  const cleanMonthPlans = planCleanMonthBills(ctx);
  book.assignAll();

  const pastBills: PastBill[] = plannedPastBills.map((planned, index) => {
    const bill: PastBill = {
      id: `pb-${String(index + 1).padStart(4, "0")}`,
      vendorId: planned.vendor.id,
      invoiceNumber: book.numberFor(planned.key),
      invoiceDate: planned.invoiceDate,
      amountCents: planned.amountCents,
      poId: planned.poId,
      paidOn: planned.paidOn,
      accountFingerprint: fingerprintAccount(planned.vendor.account.routingNumber, planned.vendor.account.accountNumber),
    };
    if (planned.poLines) bill.lines = planned.poLines;
    return bill;
  });
  const vendors = buildVendorRecords(pastBills);
  const purchaseOrders: PurchaseOrder[] = orders.map((o) => o.po);
  const deliveries: Delivery[] = orders.flatMap((o) => o.deliveries.map((d) => d.delivery));

  const inbox = await renderSet(composeAll(inboxPlans), (draft) => draft.key);
  expectInboxFacts(inbox.map((r) => r.bill));
  const labeledDrafts = createSeededRandom("labeled-order").shuffled(composeAll(labeledPlans));
  const labeled = await renderSet(labeledDrafts, (_draft, index) => `lab-${String(index + 1).padStart(2, "0")}`);
  const cleanDrafts = createSeededRandom("clean-month-order").shuffled(composeAll(cleanMonthPlans));
  const cleanMonth = await renderSet(cleanDrafts, (_draft, index) => `cm-${String(index + 1).padStart(2, "0")}`);
  expectNoRecentSameAmount([...inbox, ...labeled, ...cleanMonth].map((r) => r.bill), vendors, pastBills);

  const files: SeedFile[] = [
    jsonFile("src/data/vendors.json", vendors),
    jsonFile("src/data/purchase-orders.json", purchaseOrders),
    jsonFile("src/data/deliveries.json", deliveries),
    jsonFile("src/data/past-bills.json", pastBills),
    jsonFile(
      "src/data/inbox.json",
      inbox.map((r) => r.bill),
    ),
    ...inbox.map((r) => ({ path: `public/bills/${r.bill.id}.pdf`, contents: r.pdfBytes })),
    jsonFile(
      "evals/data/labeled.json",
      labeled.map((r) => r.bill),
    ),
    jsonFile(
      "evals/data/clean-month.json",
      cleanMonth.map((r) => r.bill),
    ),
  ];

  const months = new Map<string, { count: number; cents: number }>();
  for (const bill of pastBills) {
    const month = bill.paidOn.slice(0, 7);
    const entry = months.get(month) ?? { count: 0, cents: 0 };
    entry.count += 1;
    entry.cents += bill.amountCents;
    months.set(month, entry);
  }
  const totalCents = pastBills.reduce((sum, b) => sum + b.amountCents, 0);
  const unclaimed = orders
    .flatMap((o) => o.deliveries)
    .filter((d) => !d.billedInHistory && !ctx.claimedDeliveryIds().has(d.delivery.id))
    .map((d) => d.delivery.id);
  const summary = [
    `vendors: ${vendors.length}, purchase orders: ${purchaseOrders.length}, deliveries: ${deliveries.length}`,
    `past bills: ${pastBills.length} (${pastBills.filter((b) => b.poId).length} on a PO), average $${(totalCents / pastBills.length / 100).toFixed(2)}`,
    `bills per payment month: ${[...months.entries()].map(([m, e]) => `${m}=${e.count}`).join(" ")}`,
    `inbox: ${inbox.length}, labeled: ${labeled.length}, clean-month: ${cleanMonth.length}`,
    `unbilled deliveries not claimed by any bill: ${unclaimed.length === 0 ? "none" : unclaimed.join(", ")}`,
  ];
  return { files, summary };
}

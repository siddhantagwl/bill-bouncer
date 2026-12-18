/**
 * Integration: the same bill (or the same delivery) coming in twice in ONE session, checked the
 * way POST /api/check does it (real intake, check engine, scripted models through the real agent
 * and payment gate, then applyBillRunToSession). Past paid bills don't know about this week's
 * payments, so these copies must be caught from the session's own drafts. No network, no model.
 */
import { describe, expect, it } from "vitest";
import type { CheckId, IncomingBill, RunBillResult, SessionState } from "@/lib/domain/types";
import { getInboxBill } from "@/lib/seed";
import { applyBillRunToSession } from "@/lib/ui/session-updates";
import {
  checkBillInSession,
  draftsForBill,
  emptyTestSession,
  makeTestInvoiceBill,
  runBillInSession,
  scheduleEveryDraft,
  type TestInvoiceSpec,
} from "./test-support/session-bills";

function inboxBill(id: string): IncomingBill {
  const bill = getInboxBill(id);
  if (!bill) throw new Error(`${id} is not seeded`);
  return bill;
}

function checkOf(result: RunBillResult, id: CheckId) {
  const found = result.run.report.checks.find((check) => check.id === id);
  if (!found) throw new Error(`missing check ${id}`);
  return found;
}

function totalLinedUpCents(state: SessionState): number {
  return state.drafts.filter((draft) => draft.status !== "rejected").reduce((sum, draft) => sum + draft.amountCents, 0);
}

/** A Harbor invoice on PO-1042 for `totalCents`, as one line. */
function harborInvoice(overrides: Partial<TestInvoiceSpec> & { id: string; totalCents: number }): Promise<IncomingBill> {
  return makeTestInvoiceBill({
    supplierName: "Harbor Mechanical Supply",
    invoiceNumber: "INV-HM-20931",
    poNumber: "PO-1042",
    fromAddress: null,
    lines: [{ description: "AC condensing units and furnaces", quantity: 1, unit: "ea", unitPriceCents: overrides.totalCents }],
    ...overrides,
  });
}

async function sessionWithBill01(options: { signed: boolean }): Promise<SessionState> {
  const { state, result } = await checkBillInSession(emptyTestSession(), inboxBill("bill-01"));
  expect(result.run.report.decision.lane).toBe("ready");
  expect(draftsForBill(state, "bill-01")).toHaveLength(1);
  return options.signed ? scheduleEveryDraft(state) : state;
}

describe("the same invoice number again (F1)", () => {
  it("blocks a PDF copy of a signed bill even when its amount is $1 less, and says it's already lined up", async () => {
    const state = await sessionWithBill01({ signed: true });
    const copy = await harborInvoice({ id: "cb-copy-inv", totalCents: 841_100 });

    const { state: after, result } = await checkBillInSession(state, copy);

    expect(result.run.report.decision.lane).toBe("blocked");
    const notPaid = checkOf(result, "not-paid-before");
    expect(notPaid.status).toBe("fail");
    expect(notPaid.ruleId).toBe("R-DUP-INVOICE");
    expect(notPaid.detail).toContain("INV-HM-20931");
    expect(notPaid.detail).not.toContain("we haven't paid");
    expect(result.draft).toBeNull();
    expect(draftsForBill(after, "cb-copy-inv")).toEqual([]);
  });

  it("blocks the copy under the session lock when both were checked at the same time", async () => {
    const empty = emptyTestSession();
    const copy = await harborInvoice({ id: "cb-copy-race", totalCents: 841_100 });
    const [original, duplicate] = await Promise.all([runBillInSession(empty, inboxBill("bill-01")), runBillInSession(empty, copy)]);
    expect(duplicate.draft).not.toBeNull();

    const saved = applyBillRunToSession(applyBillRunToSession(empty, original), duplicate);

    expect(saved.runs["cb-copy-race"].report.decision.lane).toBe("blocked");
    expect(draftsForBill(saved, "cb-copy-race")).toEqual([]);
    expect(totalLinedUpCents(saved)).toBe(841_200);
    expect(saved.audit.at(-1)).toMatchObject({ action: "payment-withdrawn", billId: "cb-copy-race" });
  });
});

describe("the same delivery billed twice on one PO (F2)", () => {
  it("doesn't line up more against PO-1042 than was delivered: an $8,400 PDF and an $8,411 email both need a look", async () => {
    let state = await sessionWithBill01({ signed: false });

    const pdf = await harborInvoice({ id: "cb-po-pdf", invoiceNumber: "INV-HM-20977", totalCents: 840_000 });
    const first = await checkBillInSession(state, pdf);
    state = first.state;
    expect(first.result.run.report.decision.lane).not.toBe("ready");
    expect(checkOf(first.result, "matches-order").status).not.toBe("pass");
    expect(checkOf(first.result, "matches-order").detail).toContain("lined up");

    const email = await harborInvoice({ id: "cb-po-email", invoiceNumber: "INV-HM-20978", fromAddress: "ar@harbormech.example", totalCents: 841_100 });
    const second = await checkBillInSession(state, email);
    expect(second.result.run.report.decision.lane).not.toBe("ready");

    expect(totalLinedUpCents(second.state)).toBe(841_200);
  });

  it("doesn't verify the assistant's match of a bill-03 resend against the cases bill-03 already used", async () => {
    const checked = await checkBillInSession(emptyTestSession(), inboxBill("bill-03"));
    expect(checked.result.run.report.decision.lane).toBe("ready");
    expect(checked.result.draft?.amountCents).toBe(122_400);

    const resend = await makeTestInvoiceBill({
      id: "cb-msm-resend",
      supplierName: "Metro Sheet Metal",
      invoiceNumber: "INV-MSM-5521",
      poNumber: null,
      fromAddress: "accounts@metrosheetmetal.example",
      lines: [{ description: "6in galvanized elbow", quantity: 72, unit: "ea", unitPriceCents: 1_699 }],
    });
    const { state, result } = await checkBillInSession(checked.state, resend);

    expect(result.run.report.decision.lane).not.toBe("ready");
    expect(result.run.agent.poMatch?.verified ?? false).toBe(false);
    expect(draftsForBill(state, "cb-msm-resend")).toEqual([]);
  });

  it("holds the second bill on the same PO under the session lock when both were checked at the same time", async () => {
    const empty = emptyTestSession();
    const pdf = await harborInvoice({ id: "cb-po-race", invoiceNumber: "INV-HM-20977", totalCents: 840_000 });
    const [original, second] = await Promise.all([runBillInSession(empty, inboxBill("bill-01")), runBillInSession(empty, pdf)]);
    expect(second.draft).not.toBeNull();

    const saved = applyBillRunToSession(applyBillRunToSession(empty, original), second);

    expect(saved.runs["cb-po-race"].report.decision.lane).toBe("review");
    expect(draftsForBill(saved, "cb-po-race")).toEqual([]);
    expect(totalLinedUpCents(saved)).toBe(841_200);
  });
});

describe("an already-paid invoice, reformatted and a few cents off (F3)", () => {
  it("blocks Summit 'INV-07781' for $412.55: it's paid invoice INV-7781", async () => {
    const bill = await makeTestInvoiceBill({
      id: "cb-summit-reformatted",
      supplierName: "Summit Uniforms",
      invoiceNumber: "INV-07781",
      poNumber: null,
      fromAddress: "billing@summituniforms.example",
      lines: [{ description: "Uniform rental and laundry", quantity: 1, unit: "ea", unitPriceCents: 41_255 }],
    });
    const { result } = await checkBillInSession(emptyTestSession(), bill);
    expect(checkOf(result, "not-paid-before").ruleId).toBe("R-DUP-INVOICE");
    expect(result.run.report.decision.lane).toBe("blocked");
    expect(result.draft).toBeNull();
  });

  it("asks for a look at a Summit bill a few cents off the one paid on 2026-11-20, whatever its number", async () => {
    const bill = await makeTestInvoiceBill({
      id: "cb-summit-near",
      supplierName: "Summit Uniforms",
      invoiceNumber: "INV-7799",
      poNumber: null,
      fromAddress: "billing@summituniforms.example",
      lines: [{ description: "Uniform rental and laundry", quantity: 1, unit: "ea", unitPriceCents: 41_255 }],
    });
    const { result } = await checkBillInSession(emptyTestSession(), bill);
    expect(checkOf(result, "not-paid-before").ruleId).toBe("R-DUP-AMOUNT");
    expect(result.run.report.decision.lane).toBe("review");
  });
});

describe("a near-copy of a regular bill lined up this session (MP-3)", () => {
  it("holds a Ridgeline statement one cent off bill-02, so the two can't be signed together", async () => {
    const checked = await checkBillInSession(emptyTestSession(), inboxBill("bill-02"));
    expect(checked.result.draft?.signTier).toBe("batch");

    const nearCopy = await makeTestInvoiceBill({
      id: "cb-ridgeline-near",
      supplierName: "Ridgeline Fleet Fuel",
      invoiceNumber: "RFF-31299",
      poNumber: null,
      fromAddress: "billing@ridgelinefuel.example",
      lines: [{ description: "Fleet fuel", quantity: 1, unit: "ea", unitPriceCents: 38_641 }],
    });
    const { state, result } = await checkBillInSession(checked.state, nearCopy);

    expect(result.run.report.decision.lane).toBe("review");
    expect(checkOf(result, "not-paid-before").ruleId).toBe("R-DUP-DRAFT");
    expect(draftsForBill(state, "cb-ridgeline-near")).toEqual([]);
  });

  it("allows as many regular bills a week as the supplier usually sends, and holds the next one", async () => {
    let state = (await checkBillInSession(emptyTestSession(), inboxBill("bill-02"))).state;
    const statement = (id: string, cents: number) =>
      makeTestInvoiceBill({
        id,
        supplierName: "Ridgeline Fleet Fuel",
        invoiceNumber: `RFF-${id}`,
        poNumber: null,
        fromAddress: "billing@ridgelinefuel.example",
        lines: [{ description: "Fleet fuel", quantity: 1, unit: "ea", unitPriceCents: cents }],
      });

    // Ridgeline sends up to two statements in a week (two fuel cards, same day).
    const second = await checkBillInSession(state, await statement("cb-rff-2", 35_000));
    expect(second.result.run.report.decision.lane).toBe("ready");
    state = second.state;

    const third = await checkBillInSession(state, await statement("cb-rff-3", 36_000));
    expect(third.result.run.report.decision.lane).toBe("review");
    expect(checkOf(third.result, "matches-order").ruleId).toBe("R-PO-MISSING");
    expect(draftsForBill(third.state, "cb-rff-3")).toEqual([]);
  });
});

describe("no-PO bills from a supplier that bills against orders (F7)", () => {
  it("doesn't treat a $451 Harbor bill without a PO as a regular bill", async () => {
    const bill = await harborInvoice({ id: "cb-harbor-nopo", invoiceNumber: "INV-HM-20990", poNumber: null, fromAddress: "ar@harbormech.example", totalCents: 45_100 });
    const { result } = await checkBillInSession(emptyTestSession(), bill);
    expect(checkOf(result, "matches-order").ruleId).toBe("R-PO-MISSING");
    expect(result.run.report.decision.lane).toBe("review");
    expect(result.draft).toBeNull();
    expect(result.run.agent.summary).not.toContain("matches what we ordered");
  });
});

describe("a different account that shares the last 4 digits (F6)", () => {
  it("reports Granite Bank account 88804471 as a different account from Harbor's (also ending 4471)", async () => {
    const bill = await harborInvoice({
      id: "cb-harbor-last4",
      invoiceNumber: "INV-HM-20995",
      fromAddress: "ar@harbormech.example",
      totalCents: 840_000,
      message: "Please remit by ACH to Granite Bank account 88804471.",
    });
    const { result } = await checkBillInSession(emptyTestSession(), bill);

    expect(result.run.intake.accounts.some((account) => account.accountNumber === "88804471")).toBe(true);
    const bank = checkOf(result, "bank-account-on-file");
    expect(bank.status).toBe("fail");
    expect(bank.ruleId).toBe("R-BANK-CHANGED");
    expect(bank.detail).not.toMatch(/^Matches/);
    expect(result.run.report.decision.lane).toBe("call");
    expect(result.draft).toBeNull();
  });
});

describe("a re-check that reads a different total than the earlier draft (MP-6)", () => {
  it("replaces the stale unsigned draft with one for the new total, instead of ending ready with no draft", async () => {
    const first = await checkBillInSession(emptyTestSession(), inboxBill("bill-02"));
    // An earlier live check read the statement as $380.00 and lined that up.
    const stale = { ...first.state.drafts[0], amountCents: 38_000 };
    const state = { ...first.state, drafts: [stale] };

    const { state: after, result } = await checkBillInSession(state, inboxBill("bill-02"));

    expect(result.run.report.decision.lane).toBe("ready");
    expect(result.draft?.amountCents).toBe(38_640);
    expect(draftsForBill(after, "bill-02").map((draft) => draft.amountCents)).toEqual([38_640]);
  });

  it("still refuses a second draft when the earlier one is for exactly this payment", async () => {
    const first = await checkBillInSession(emptyTestSession(), inboxBill("bill-02"));
    const { state: after, result } = await checkBillInSession(first.state, inboxBill("bill-02"));
    expect(result.draft).toBeNull();
    expect(draftsForBill(after, "bill-02")).toEqual(first.state.drafts);
  });
});

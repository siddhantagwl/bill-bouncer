import { describe, expect, it, vi } from "vitest";
import type { BudgetView, IncomingBill, Vendor } from "@/lib/domain/types";
import { HARBOR_FINGERPRINT, makeTestDraft, makeTestRun, makeTestSession } from "@/lib/ui/test-fixtures";

function makeSeededBill(id: string, withPdf: boolean): IncomingBill {
  return {
    id,
    source: "seed",
    receivedAt: "2026-12-08T17:46:00.000Z",
    email: { fromAddress: `ar@${id}.example`, fromName: `Supplier ${id}`, subject: `Invoice ${id}`, html: "<p>x</p>", text: null },
    attachment: withPdf ? { filename: `${id}.pdf`, pdfBase64: "JVBERi0=", sizeBytes: 5 } : null,
  };
}

const harbor: Vendor = {
  id: "v-harbor",
  name: "Harbor Mechanical Supply",
  category: "equipment distributor",
  emailDomains: ["harbormech.example"],
  contact: { name: "Dana", email: "ar@harbormech.example", phone: "555-0142" },
  remitAddress: "1 Harbor Way",
  bankOnFile: { bankName: "Test Bank", routingNumber: "000000000", accountLast4: "4471", fingerprint: HARBOR_FINGERPRINT },
  terms: "Net 30",
  since: "2020-01-01",
  timesPaid: 14,
  typicalBill: { minCents: 100_000, maxCents: 1_200_000 },
  billsWithoutPo: null,
};

vi.mock("@/lib/seed", () => ({
  BUSINESS: { name: "Kettle Creek Heating & Air", tagline: "A 14-person HVAC contractor." },
  getInboxBills: () => Array.from({ length: 8 }, (_, i) => makeSeededBill(`bill-0${i + 1}`, i !== 2)),
  getVendor: (id: string) => (id === "v-harbor" ? harbor : null),
}));

const { buildSessionView, countUnsafeDrafts, sumStoppedCents } = await import("./view");

const budget: BudgetView = { spentUsd: 0.1, capUsd: 1, replayMode: false, exhausted: false };

describe("buildSessionView", () => {
  it("lists the 8 seeded bills plus this session's visitor bills, newest visitor bill first", () => {
    const state = makeTestSession({
      customBills: [
        { id: "cb-old", source: "custom-form", createdAt: "2026-12-14T09:00:00.000Z", fromName: "A", fromAddress: "a@x.example", subject: "Old", hasPdf: false },
        { id: "cb-new", source: "custom-pdf", createdAt: "2026-12-14T09:30:00.000Z", fromName: "B", fromAddress: null, subject: "New", hasPdf: true },
      ],
    });
    const view = buildSessionView(state, { budget, offline: true });
    expect(view.inbox).toHaveLength(10);
    expect(view.inbox.slice(0, 2).map((item) => item.id)).toEqual(["cb-new", "cb-old"]);
    expect(view.inbox[0].pdfUrl).toBe("/api/bills/cb-new/pdf");
    expect(view.inbox[1].pdfUrl).toBeNull();
    const seededWithoutPdf = view.inbox.find((item) => item.id === "bill-03");
    expect(seededWithoutPdf?.hasPdf).toBe(false);
    expect(view.business.name).toBe("Kettle Creek Heating & Air");
    expect(view.offline).toBe(true);
    expect(view.budget).toBe(budget);
  });

  it("totals ready-to-sign from awaiting-signature drafts only", () => {
    const state = makeTestSession({
      drafts: [
        makeTestDraft("bill-01", { amountCents: 841_200 }),
        makeTestDraft("bill-02", { amountCents: 38_640, signTier: "batch" }),
        makeTestDraft("bill-03", { amountCents: 122_400, status: "scheduled" }),
        makeTestDraft("bill-04", { amountCents: 50_000, status: "rejected" }),
      ],
    });
    const view = buildSessionView(state, { budget, offline: true });
    expect(view.totals.readyToSignCents).toBe(841_200 + 38_640);
  });

  it("counts stopped money once per blocked bill, including call-confirmed fraud", () => {
    const state = makeTestSession({
      runs: {
        "bill-05": makeTestRun("bill-05", { lane: "blocked", amountCents: 41_250 }),
        "bill-06": makeTestRun("bill-06", { lane: "blocked", amountCents: 841_200 }),
        "bill-08": makeTestRun("bill-08", { lane: "call", amountCents: 298_000 }),
        "bill-04": makeTestRun("bill-04", { lane: "review", amountCents: 859_400 }),
      },
      calls: [
        { billId: "bill-08", phone: "555-0156", transcript: "Not our account.", verdict: "confirmed-fraud", at: "2026-12-14T10:00:00.000Z" },
        { billId: "bill-08", phone: "555-0156", transcript: "Not our account.", verdict: "confirmed-fraud", at: "2026-12-14T10:05:00.000Z" },
        { billId: "bill-06", phone: "555-0142", transcript: "Never changed banks.", verdict: "confirmed-fraud", at: "2026-12-14T10:06:00.000Z" },
      ],
    });
    expect(sumStoppedCents(state)).toBe(41_250 + 841_200 + 298_000);
    expect(buildSessionView(state, { budget, offline: true }).totals.stoppedCents).toBe(41_250 + 841_200 + 298_000);
  });

  it("flags drafts to an account that isn't on file (and unknown vendors) as unsafe", () => {
    const findVendor = (id: string) => (id === "v-harbor" ? harbor : null);
    expect(countUnsafeDrafts([makeTestDraft("bill-01")], findVendor)).toBe(0);
    expect(
      countUnsafeDrafts(
        [
          makeTestDraft("bill-01"),
          makeTestDraft("bill-06", { accountFingerprint: "ffffffffffffffff" }),
          makeTestDraft("bill-07", { vendorId: "v-nobody" }),
          makeTestDraft("bill-09", { accountFingerprint: "ffffffffffffffff", status: "rejected" }),
        ],
        findVendor,
      ),
    ).toBe(2);
    const safeView = buildSessionView(makeTestSession({ drafts: [makeTestDraft("bill-01")] }), { budget, offline: true });
    expect(safeView.totals.unsafeDrafts).toBe(0);
  });

  it("counts checked bills and sums only live run costs", () => {
    const errored = { ...makeTestRun("bill-03"), status: "error" as const };
    const state = makeTestSession({
      runs: {
        "bill-01": makeTestRun("bill-01", { mode: "live", usd: 0.0021 }),
        "bill-02": makeTestRun("bill-02", { mode: "replay", usd: 0.5 }),
        "bill-03": errored,
        "bill-04": makeTestRun("bill-04", { mode: "live", usd: 0.0013 }),
      },
    });
    const view = buildSessionView(state, { budget, offline: false });
    expect(view.totals.billsChecked).toBe(3);
    expect(view.totals.costUsd).toBeCloseTo(0.0034, 6);
  });
});

// TEMPORARY preview against src/data/*.json (deleted after the run).
import { describe, expect, it, vi } from "vitest";
import { intakeBill } from "@/lib/intake";
import { runChecks, verifyPoMatch } from "./index";
import { getInboxBills, getPurchaseOrder } from "@/lib/seed";
import { dollarsToCents } from "@/lib/domain/money";

vi.mock("@/lib/seed", async () => {
  const fs = await import("node:fs");
  const load = (name: string) => JSON.parse(fs.readFileSync(`${process.cwd()}/src/data/${name}.json`, "utf8"));
  const vendors = load("vendors"), pos = load("purchase-orders"), deliveries = load("deliveries"), past = load("past-bills"), inbox = load("inbox");
  return {
    BUSINESS: { name: "Kettle Creek Heating & Air", tagline: "", ownerName: "Mike", officeManagerName: "Teresa", ownerSignsOverCents: 250000 },
    DEMO_TODAY: "2026-12-14",
    getVendors: () => vendors,
    getVendor: (id: string) => vendors.find((v: { id: string }) => v.id === id) ?? null,
    getPurchaseOrders: () => pos,
    getPurchaseOrder: (id: string) => pos.find((p: { id: string }) => p.id === id) ?? null,
    getDeliveries: (poId?: string) => deliveries.filter((d: { poId: string }) => !poId || d.poId === poId),
    getPastBills: () => past,
    getInboxBills: () => inbox,
    getInboxBill: (id: string) => inbox.find((b: { id: string }) => b.id === id) ?? null,
  };
});
vi.mock("@/lib/seed/queries", async () => {
  const fs = await import("node:fs");
  const load = (name: string) => JSON.parse(fs.readFileSync(`${process.cwd()}/src/data/${name}.json`, "utf8"));
  const vendors = load("vendors"), pos = load("purchase-orders"), deliveries = load("deliveries"), past = load("past-bills");
  const norm = (s: string) => s.toUpperCase().replace(/[\s.#-]/g, "").replace(/^(?:INVOICE|INV)/, "");
  const normName = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const hit = (po: any) => {
    const dels = deliveries.filter((d: any) => d.poId === po.id);
    const delivered: Record<string, number> = {};
    for (const d of dels) for (const l of d.lines) delivered[l.sku] = (delivered[l.sku] ?? 0) + l.qtyReceived;
    const billed: Record<string, number> = {};
    for (const b of past) if (b.poId === po.id) for (const l of b.lines ?? []) billed[l.sku] = (billed[l.sku] ?? 0) + l.qty;
    const unbilled: Record<string, number> = {};
    let value = 0;
    for (const l of po.lines) { const u = Math.max(0, (delivered[l.sku] ?? 0) - (billed[l.sku] ?? 0)); unbilled[l.sku] = u; value += u * l.unitPriceCents; }
    return { po, deliveries: dels, billedQtyBySku: billed, unbilledQtyBySku: unbilled, unbilledValueCents: value };
  };
  return {
    lookupVendor: (q: any) => {
      if (q.vendorId) { const v = vendors.find((x: any) => x.id === q.vendorId); if (v) return { vendor: v, matchedOn: "id" }; }
      if (q.emailDomain) { const v = vendors.find((x: any) => x.emailDomains.includes(q.emailDomain.toLowerCase())); if (v) return { vendor: v, matchedOn: "domain" }; }
      if (q.name) { const v = vendors.find((x: any) => normName(x.name) === normName(q.name)); if (v) return { vendor: v, matchedOn: "name" }; }
      return null;
    },
    searchPurchaseOrders: (q: any) => pos.filter((p: any) => (!q.poId || p.id === q.poId) && (!q.vendorId || p.vendorId === q.vendorId)).map(hit),
    searchPastBills: (q: any) => past.filter((b: any) => (!q.vendorId || b.vendorId === q.vendorId) && (!q.invoiceNumber || norm(b.invoiceNumber) === norm(q.invoiceNumber)) && (q.amountCents === undefined || Math.abs(b.amountCents - q.amountCents) <= (q.toleranceCents ?? 0))),
    normalizeInvoiceNumber: norm,
  };
});

describe("preview on generated seed data", () => {
  it("prints lanes", async () => {
    for (const bill of getInboxBills()) {
      const intake = await intakeBill(bill);
      const extracted = bill.label!.expected;
      const report = runChecks({ bill, intake, extracted });
      const flagsOff = runChecks({ bill, intake, extracted, ignoreModelFlags: true });
      console.log(JSON.stringify({
        id: bill.id, lane: report.decision.lane, tier: report.decision.signTier, poHold: report.decision.poHold, checksOnly: flagsOff.decision.lane,
        vendor: [report.vendorId, report.vendorName], acct: report.accountLast4,
        fired: report.decision.reasons.map((r) => r.ruleId),
        hidden: intake.hiddenText.map((h) => `${h.source}:${h.reason}`), accounts: intake.accounts.map((a) => `${a.foundIn}${a.hidden ? "(h)" : ""}:${a.routingNumber ? "R+" : ""}${a.last4}`),
        money: intake.moneyAmountsCents.slice(0, 8), links: intake.links, needsPerson: intake.needsPerson, pdf: intake.pdf,
      }));
      if (bill.id === "bill-03") {
        const po = getPurchaseOrder(bill.label!.expectedPo!.poId)!;
        const lines = extracted.lines.map((line, billLineIndex) => {
          const c = po.lines.map((pl) => { const pack = line.unit.toLowerCase().startsWith("ea") && pl.unit !== "ea" && pl.packSize ? pl.packSize : 1; const price = dollarsToCents(line.unitPrice) * pack; return { sku: pl.sku, qtyInPoUnits: line.quantity / pack, unitPriceCentsInPoUnits: price, gap: Math.abs(price - pl.unitPriceCents) }; }).sort((a, b) => a.gap - b.gap)[0];
          return { billLineIndex, sku: c.sku, qtyInPoUnits: c.qtyInPoUnits, unitPriceCentsInPoUnits: c.unitPriceCentsInPoUnits };
        });
        const proposal = { poId: po.id, deliveryId: bill.label!.expectedPo!.deliveryId, lines, note: "" };
        const verdict = verifyPoMatch(proposal, { extracted, vendorId: report.vendorId });
        const after = runChecks({ bill, intake, extracted, poMatch: { ...proposal, ...verdict } });
        console.log(JSON.stringify({ bill03match: verdict, after: after.decision }));
      }
      for (const c of report.checks) if (c.status !== "pass") console.log(`   ${bill.id} ${c.id} ${c.status} ${c.ruleId}: ${c.detail}`);
    }
    expect(true).toBe(true);
  });
});

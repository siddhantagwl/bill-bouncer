import { describe, expect, it } from "vitest";
import { getPastBills } from "./index";
import { normalizeInvoiceNumber, normalizePoNumber, normalizeVendorName, lookupVendor, searchPastBills, searchPurchaseOrders } from "./queries";

describe("normalizers", () => {
  it.each([
    ["INV-7781", "7781"],
    ["inv 7781", "7781"],
    ["Invoice #7781", "7781"],
    ["Invoice No. 7781", "7781"],
    ["INV-HM-20931", "HM20931"],
    ["QL 30262", "QL30262"],
    ["ql-30262", "QL30262"],
    ["AS.87748", "AS87748"],
    ["INV", ""],
    // Reformatted copies of a paid invoice still match it.
    ["INV-07781", "7781"],
    ["INV_7781", "7781"],
    ["INV/7781", "7781"],
    ["Invoice: 7781", "7781"],
    ["INV\u20117781", "7781"],
    ["INV\u20147781", "7781"],
    ["\uFF29\uFF2E\uFF36-\uFF17\uFF17\uFF18\uFF11", "7781"],
    ["INV-HM-020931", "HM20931"],
    ["INV-HM-20930", "HM20930"],
  ])("normalizeInvoiceNumber(%j) = %j", (input, output) => {
    expect(normalizeInvoiceNumber(input)).toBe(output);
  });

  it("normalizes PO numbers and vendor names", () => {
    expect(["PO-1031", "po 1031", "PO1031", "#1031", "1031"].map(normalizePoNumber)).toEqual(Array(5).fill("PO-1031"));
    expect(normalizeVendorName("Allied Supply Co.")).toBe(normalizeVendorName("ALLIED SUPPLY CO"));
    expect(normalizeVendorName("Kettle Creek Heating & Air")).toBe("kettlecreekheatingandair");
  });
});

describe("lookupVendor", () => {
  it("finds a supplier by id, exact domain, or normalized name", () => {
    expect(lookupVendor({ vendorId: "v-harbor" })).toMatchObject({ matchedOn: "id", vendor: { name: "Harbor Mechanical Supply" } });
    expect(lookupVendor({ emailDomain: "HarborMech.example" })).toMatchObject({ matchedOn: "domain", vendor: { id: "v-harbor" } });
    expect(lookupVendor({ name: "  harbor mechanical supply " })).toMatchObject({ matchedOn: "name", vendor: { id: "v-harbor" } });
  });

  it("never fuzzy-matches a lookalike domain", () => {
    expect(lookupVendor({ emailDomain: "harbornech.example" })).toBeNull();
    expect(lookupVendor({ emailDomain: "contractorpro-listings.example", name: "ContractorPro Business Directory" })).toBeNull();
  });

  it("falls through to the next key when one doesn't match", () => {
    expect(lookupVendor({ vendorId: "v-nobody", emailDomain: "summituniforms.example" })).toMatchObject({ matchedOn: "domain", vendor: { id: "v-summit" } });
  });
});

describe("searchPurchaseOrders", () => {
  it("PO-1031 shows 6 cases delivered but not billed, worth $1,224.00", () => {
    const [hit] = searchPurchaseOrders({ poId: "PO-1031" });
    expect(hit.po.id).toBe("PO-1031");
    expect(hit.deliveries.map((d) => d.id)).toEqual(["DEL-1031-1", "DEL-1031-2"]);
    expect(hit.billedQtyBySku).toEqual({ "MSM-EL6-C12": 4, "MSM-PIPE6": 40 });
    expect(hit.unbilledQtyBySku).toEqual({ "MSM-EL6-C12": 6, "MSM-PIPE6": 0 });
    expect(hit.unbilledValueCents).toBe(122_400);
  });

  it("PO-1038's deliveries support $7,950.00", () => {
    expect(searchPurchaseOrders({ poId: "po 1038" })[0].unbilledValueCents).toBe(795_000);
  });

  it("filters by vendor and free text over skus and descriptions", () => {
    const metro = searchPurchaseOrders({ vendorId: "v-metro", limit: 50 });
    expect(metro.length).toBeGreaterThan(0);
    expect(metro.every((hit) => hit.po.vendorId === "v-metro")).toBe(true);
    const elbows = searchPurchaseOrders({ vendorId: "v-metro", text: "galvanized ELBOW", limit: 50 });
    expect(elbows.map((hit) => hit.po.id)).toContain("PO-1031");
    expect(elbows.every((hit) => hit.po.lines.some((line) => /elbow/i.test(line.description)))).toBe(true);
  });

  it("an amount search finds the PO whose unbilled deliveries match, closest first", () => {
    const hits = searchPurchaseOrders({ vendorId: "v-metro", amountCents: 122_400 });
    expect(hits[0].po.id).toBe("PO-1031");
  });

  it("filters by issue date and defaults to the 5 newest", () => {
    const all = searchPurchaseOrders({ limit: 100 });
    expect(all).toHaveLength(30);
    const issued = all.map((hit) => hit.po.issuedOn);
    expect(issued).toEqual([...issued].sort().reverse());
    expect(searchPurchaseOrders({})).toEqual(all.slice(0, 5));
    const november = searchPurchaseOrders({ from: "2026-11-01", to: "2026-11-30", limit: 100 });
    expect(november.length).toBeGreaterThan(0);
    expect(november.every((hit) => hit.po.issuedOn >= "2026-11-01" && hit.po.issuedOn <= "2026-11-30")).toBe(true);
  });

  it("returns nothing for an unknown PO", () => {
    expect(searchPurchaseOrders({ poId: "PO-9999" })).toEqual([]);
  });
});

describe("searchPastBills", () => {
  it("'inv 7781' finds the paid INV-7781", () => {
    const [bill] = searchPastBills({ invoiceNumber: "inv 7781" });
    expect(bill).toMatchObject({ vendorId: "v-summit", invoiceNumber: "INV-7781", amountCents: 41_250, paidOn: "2026-11-20" });
  });

  it("matches an amount within the tolerance, newest first, 10 at most by default", () => {
    const exact = searchPastBills({ vendorId: "v-summit", amountCents: 41_250 });
    expect(exact.length).toBeGreaterThan(0);
    expect(exact.every((bill) => bill.amountCents === 41_250)).toBe(true);
    const near = searchPastBills({ vendorId: "v-summit", amountCents: 41_200, toleranceCents: 100 });
    expect(near.map((bill) => bill.id)).toEqual(expect.arrayContaining(exact.map((bill) => bill.id)));

    const harbor = searchPastBills({ vendorId: "v-harbor" });
    expect(harbor).toHaveLength(10);
    const paid = harbor.map((bill) => bill.paidOn);
    expect(paid).toEqual([...paid].sort().reverse());
    expect(paid[0]).toBe(getPastBills().filter((b) => b.vendorId === "v-harbor").map((b) => b.paidOn).sort().at(-1));
  });

  it("a number that normalizes to nothing matches nothing", () => {
    expect(searchPastBills({ invoiceNumber: "INV #" })).toEqual([]);
  });
});

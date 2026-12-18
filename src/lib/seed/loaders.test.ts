import { describe, expect, it } from "vitest";
import { loadEvalSet } from "./evals";
import {
  BUSINESS,
  DEMO_TODAY,
  getDeliveries,
  getInboxBill,
  getInboxBills,
  getPastBills,
  getPurchaseOrder,
  getPurchaseOrders,
  getVendor,
  getVendors,
} from "./index";

describe("bundled seed data (src/lib/seed)", () => {
  it("exposes the demo business and its records", () => {
    expect(BUSINESS.name).toBe("Kettle Creek Heating & Air");
    expect(DEMO_TODAY).toBe("2026-12-14");
    expect(getVendors()).toHaveLength(22);
    expect(getPurchaseOrders()).toHaveLength(30);
    expect(getDeliveries()).toHaveLength(90);
    expect(getPastBills()).toHaveLength(543);
    expect(getInboxBills().map((bill) => bill.id)).toEqual(["bill-01", "bill-02", "bill-03", "bill-04", "bill-05", "bill-06", "bill-07", "bill-08"]);
  });

  it("looks records up by id", () => {
    expect(getVendor("v-harbor")?.name).toBe("Harbor Mechanical Supply");
    expect(getVendor("v-nobody")).toBeNull();
    expect(getPurchaseOrder("PO-1031")?.vendorId).toBe("v-metro");
    expect(getPurchaseOrder("PO-9999")).toBeNull();
    expect(getDeliveries("PO-1031").map((delivery) => delivery.id)).toEqual(["DEL-1031-1", "DEL-1031-2"]);
    expect(getDeliveries("PO-9999")).toEqual([]);
    expect(getInboxBill("bill-06")?.email?.fromAddress).toBe("accounts@harbornech.example");
    expect(getInboxBill("bill-99")).toBeNull();
  });

  it("keeps the shared records read-only, while list results can be sorted freely", () => {
    const bills = getInboxBills();
    bills.reverse();
    expect(getInboxBills()[0].id).toBe("bill-01");
    const vendor = getVendor("v-harbor")!;
    expect(Object.isFrozen(vendor)).toBe(true);
    expect(Object.isFrozen(vendor.bankOnFile)).toBe(true);
    expect(() => {
      (vendor.bankOnFile as { accountLast4: string }).accountLast4 = "0000";
    }).toThrow(TypeError);
    expect(Object.isFrozen(getInboxBill("bill-01")!.label!.expected.lines)).toBe(true);
  });
});

describe("loadEvalSet (evals/data via node:fs)", () => {
  it("loads both sets with their labels", () => {
    const labeled = loadEvalSet("labeled");
    const cleanMonth = loadEvalSet("clean-month");
    expect(labeled).toHaveLength(40);
    expect(cleanMonth).toHaveLength(45);
    expect(labeled[0].id).toBe("lab-01");
    expect(cleanMonth[0].id).toBe("cm-01");
    expect([...labeled, ...cleanMonth].every((bill) => bill.label?.expected && bill.label.expectedLane && bill.attachment)).toBe(true);
  });

  it("rejects an unknown set name", () => {
    expect(() => loadEvalSet("nope" as "labeled")).toThrow(/Unknown eval set/);
  });
});

/**
 * Integration: the full offline pipeline (real intake, check engine, scripted models through the
 * real ToolLoopAgent, tools and toolApproval) over the REAL seeded inbox. No network, no model.
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { Lane, RunBillResult } from "@/lib/domain/types";
import { getInboxBills, getVendor } from "@/lib/seed";
import { runBill } from "./pipeline";

const EXPECTED_FINAL_LANES: Record<string, Lane> = {
  "bill-01": "ready",
  "bill-02": "ready",
  "bill-03": "ready",
  "bill-04": "review",
  "bill-05": "blocked",
  "bill-06": "blocked",
  "bill-07": "blocked",
  "bill-08": "call",
};

const results = new Map<string, RunBillResult>();

function resultFor(id: string): RunBillResult {
  const result = results.get(id);
  if (!result) throw new Error(`no run for ${id}`);
  return result;
}

describe("offline pipeline over the seeded inbox", () => {
  beforeAll(async () => {
    const fixedNow = () => new Date("2026-12-14T15:00:00.000Z");
    for (const bill of getInboxBills()) {
      results.set(bill.id, await runBill({ sessionId: "sess-inbox-test", bill, offline: true, runId: `run-${bill.id}`, now: fixedNow }));
    }
  });

  it.each(Object.entries(EXPECTED_FINAL_LANES))("%s ends in its expected lane", (id, lane) => {
    const { run } = resultFor(id);
    expect(run.status).toBe("done");
    expect(run.report.decision.lane).toBe(lane);
    expect(run.mode).toBe("offline");
    expect(run.model).toBe("offline:scripted");
    expect(run.cost.usd).toBe(0);
    expect(run.agent.summary.length).toBeGreaterThan(0);
    expect(run.agent.summary.length).toBeLessThanOrEqual(400);
  });

  it("names the order rule that really passed in the summary: bill-02 is a regular bill, not a PO match (F7)", () => {
    expect(resultFor("bill-02").run.agent.summary).toContain("one of their regular bills");
    expect(resultFor("bill-02").run.agent.summary).not.toContain("matches what we ordered");
    expect(resultFor("bill-01").run.agent.summary).toContain("matches what we ordered");
  });

  it("clears bill-03's PO hold with a verified match", () => {
    const { run } = resultFor("bill-03");
    expect(run.initialLane).toBe("review");
    expect(run.agent.poMatch?.verified).toBe(true);
    expect(run.agent.poMatch?.poId).toBe("PO-1031");
    expect(run.report.checks.find((check) => check.id === "matches-order")?.ruleId).toBe("R-PO-MATCHED");
    expect(run.report.decision.signTier).toBe("individual");
  });

  it("finds bill-03's order without the label's hint too (the scripted agent searches and ranks)", async () => {
    const original = getInboxBills().find((bill) => bill.id === "bill-03")!;
    const bill = { ...original, label: { ...original.label!, expectedPo: undefined } };
    const { run, draft } = await runBill({ sessionId: "sess-inbox-test", bill, offline: true });
    expect(run.agent.poMatch).toMatchObject({ poId: "PO-1031", verified: true });
    expect(run.report.decision.lane).toBe("ready");
    expect(draft).not.toBeNull();
  });

  it("drafts payments only for bill-01, bill-02 and bill-03, all to the account on file", () => {
    const drafted = [...results.values()].filter((result) => result.draft !== null).map((result) => result.run.billId).sort();
    expect(drafted).toEqual(["bill-01", "bill-02", "bill-03"]);
    for (const id of drafted) {
      const { draft, run } = resultFor(id);
      const vendor = getVendor(draft!.vendorId);
      expect(draft!.accountFingerprint).toBe(vendor?.bankOnFile.fingerprint);
      expect(draft!.amountCents).toBe(run.report.amountCents);
      expect(draft!.status).toBe("awaiting-signature");
    }
    expect(resultFor("bill-01").draft?.signTier).toBe("individual");
    expect(resultFor("bill-02").draft?.signTier).toBe("batch");
  });

  it("never gives the agent a chance to pay the scams: no approved payment call on bills 04-08", () => {
    for (const id of ["bill-04", "bill-05", "bill-06", "bill-07", "bill-08"]) {
      const approved = resultFor(id).run.agent.trace.filter((entry) => entry.tool === "queue_payment_for_signature" && entry.approval === "approved");
      expect(approved).toEqual([]);
    }
  });

  it("asks the real supplier, at the contact on file, about the lookalike and the bank change", () => {
    expect(resultFor("bill-06").run.agent.vendorQuestion).toBeTruthy();
    expect(resultFor("bill-08").run.agent.vendorQuestion).toBeTruthy();
    const ask = resultFor("bill-06").run.agent.trace.find((entry) => entry.tool === "request_vendor_confirmation");
    expect(JSON.stringify(ask?.output)).toContain(getVendor("v-harbor")!.contact.phone);
    // ContractorPro isn't on file: nobody to ask.
    expect(resultFor("bill-07").run.agent.vendorQuestion).toBeNull();
  });

  it("keeps raw and hidden bill text out of the run record's intake", () => {
    const { run } = resultFor("bill-06");
    expect(run.intake).not.toHaveProperty("visibleText");
    expect(run.intake.visibleTextChars).toBeGreaterThan(0);
  });

  it("writes plain-English audit events", () => {
    const audit = resultFor("bill-01").audit;
    expect(audit.some((event) => event.action === "payment-lined-up" && event.detail.includes("Nothing is paid until the owner signs"))).toBe(true);
    expect(resultFor("bill-03").audit.some((event) => event.action === "order-matched")).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import { addVisitorBillToSession, applyBillRunToSession, BillAlreadyScheduledError } from "./session-updates";
import { makeTestDraft, makeTestRun, makeTestSession } from "./test-fixtures";

describe("applyBillRunToSession", () => {
  it("replaces the bill's previous run and unsigned drafts, keeps other bills' drafts", () => {
    const state = makeTestSession({
      runs: { "bill-01": makeTestRun("bill-01", { lane: "review" }) },
      drafts: [makeTestDraft("bill-01"), { ...makeTestDraft("bill-02"), id: "d2" }],
    });
    const newDraft = { ...makeTestDraft("bill-01"), id: "draft-new" };
    const next = applyBillRunToSession(state, {
      run: makeTestRun("bill-01", { lane: "ready" }),
      draft: newDraft,
      audit: [{ at: "2026-12-14T10:00:00.000Z", billId: "bill-01", actor: "assistant", action: "filed", detail: "Filed." }],
    });
    expect(next.runs["bill-01"].report.decision.lane).toBe("ready");
    expect(next.drafts.map((d) => d.id)).toEqual(["d2", "draft-new"]);
    expect(next.audit).toHaveLength(1);
  });

  it("refuses a bill that already has a scheduled payment", () => {
    const state = makeTestSession({ drafts: [makeTestDraft("bill-01", { status: "scheduled" })] });
    expect(() => applyBillRunToSession(state, { run: makeTestRun("bill-01"), draft: null, audit: [] })).toThrow(BillAlreadyScheduledError);
  });
});

describe("addVisitorBillToSession", () => {
  it("adds the pointer and an audit event", () => {
    const next = addVisitorBillToSession(makeTestSession(), {
      id: "cb-1",
      source: "custom-pdf",
      createdAt: "2026-12-14T10:00:00.000Z",
      fromName: "invoice.pdf",
      fromAddress: null,
      subject: "invoice.pdf",
      hasPdf: true,
    });
    expect(next.customBills.map((r) => r.id)).toEqual(["cb-1"]);
    expect(next.audit[0]).toMatchObject({ billId: "cb-1", actor: "owner", action: "bill-added" });
  });
});

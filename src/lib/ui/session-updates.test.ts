import { describe, expect, it } from "vitest";
import { MAX_ACTIVE_VISITOR_BILLS } from "@/lib/platform/limits";
import { addVisitorBillToSession, applyBillRunToSession, BillAlreadyScheduledError, TooManyVisitorBillsError } from "./session-updates";
import { makeTestDraft, makeTestRun, makeTestSession } from "./test-fixtures";

describe("applyBillRunToSession", () => {
  it("replaces the bill's previous run and unsigned drafts, keeps other bills' drafts", () => {
    const state = makeTestSession({
      runs: { "bill-01": makeTestRun("bill-01", { lane: "review" }) },
      drafts: [makeTestDraft("bill-01"), { ...makeTestDraft("bill-02", { vendorId: "v-ridgeline", amountCents: 38_640 }), id: "d2" }],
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

  it("keeps the bill's earlier draft when a re-check is still ready for exactly that payment and made none of its own", () => {
    const earlier = makeTestDraft("bill-01");
    const state = makeTestSession({ runs: { "bill-01": makeTestRun("bill-01") }, drafts: [earlier] });
    const next = applyBillRunToSession(state, { run: makeTestRun("bill-01", { lane: "ready" }), draft: null, audit: [] });
    expect(next.drafts).toEqual([earlier]);
    const nowInReview = applyBillRunToSession(state, { run: makeTestRun("bill-01", { lane: "review" }), draft: null, audit: [] });
    expect(nowInReview.drafts).toEqual([]);
    const otherAmount = applyBillRunToSession(state, { run: makeTestRun("bill-01", { amountCents: 900_000 }), draft: null, audit: [] });
    expect(otherAmount.drafts).toEqual([]);
  });

  it("withdraws a new draft when another bill's payment of the same amount to the same supplier was saved meanwhile", () => {
    const signedUpload = makeTestDraft("cb-upload", { status: "scheduled" });
    const state = makeTestSession({ drafts: [signedUpload] });
    const next = applyBillRunToSession(state, { run: makeTestRun("bill-01"), draft: makeTestDraft("bill-01"), audit: [] });
    expect(next.drafts).toEqual([signedUpload]);
    expect(next.runs["bill-01"].report.decision.lane).toBe("review");
    expect(next.runs["bill-01"].report.decision.reasons.at(-1)?.ruleId).toBe("R-DUP-DRAFT");
    expect(next.audit.at(-1)).toMatchObject({ action: "payment-withdrawn", billId: "bill-01" });
    expect(next.audit.at(-1)?.detail).toContain("A payment of $8,412.00 to Harbor Mechanical Supply is already lined up or scheduled.");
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

  it("refuses a sixth active visitor bill (the check runs inside the session lock)", () => {
    const ref = (id: string) => ({ id, source: "custom-pdf" as const, createdAt: "2026-12-14T10:00:00.000Z", fromName: "a.pdf", fromAddress: null, subject: "a.pdf", hasPdf: true });
    let state = makeTestSession();
    for (let index = 1; index <= MAX_ACTIVE_VISITOR_BILLS; index += 1) state = addVisitorBillToSession(state, ref(`cb-${index}`));
    expect(state.customBills).toHaveLength(MAX_ACTIVE_VISITOR_BILLS);
    expect(() => addVisitorBillToSession(state, ref("cb-6"))).toThrow(TooManyVisitorBillsError);
    expect(() => addVisitorBillToSession(state, ref("cb-6"))).toThrow(/up to 5 of your own bills/);
  });
});

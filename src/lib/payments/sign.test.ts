import { beforeAll, describe, expect, it } from "vitest";
import type { PaymentDraft, SessionState } from "@/lib/domain/types";
import { signDraft } from "@/lib/platform/signing";
import { signDrafts } from "./sign";
import { PAYMENTS_TEST_NOW, sessionWithCheckedInboxBills } from "./test-support";

let checked: SessionState;

beforeAll(async () => {
  checked = await sessionWithCheckedInboxBills(["bill-01", "bill-02", "bill-03"]);
});

function draftFor(state: SessionState, billId: string): PaymentDraft {
  const draft = state.drafts.find((candidate) => candidate.billId === billId);
  if (!draft) throw new Error(`no draft for ${billId}`);
  return draft;
}

describe("signDrafts", () => {
  it("schedules a draft in the sandbox and writes the owner's audit event", () => {
    const draft = draftFor(checked, "bill-01");
    const { state, results } = signDrafts(checked, [{ draftId: draft.id, token: draft.token }], PAYMENTS_TEST_NOW);
    expect(results).toEqual([{ draftId: draft.id, ok: true }]);
    expect(draftFor(state, "bill-01")).toMatchObject({ status: "scheduled", signedAt: PAYMENTS_TEST_NOW });
    const event = state.audit[state.audit.length - 1];
    expect(event).toMatchObject({ actor: "owner", action: "payment-scheduled", billId: "bill-01" });
    expect(event.detail).toMatch(/^Signed by the owner\. \$8,412\.00 to Harbor Mechanical Supply .* No real money moves\.$/);
    // The input state is untouched (pure).
    expect(draftFor(checked, "bill-01").status).toBe("awaiting-signature");
  });

  it("rejects a tampered token, or a token for a different card", () => {
    const draft = draftFor(checked, "bill-02");
    const other = draftFor(checked, "bill-01");
    const { state, results } = signDrafts(
      checked,
      [
        { draftId: draft.id, token: `${draft.token.slice(0, -2)}xx` },
        { draftId: draft.id, token: other.token },
      ],
      PAYMENTS_TEST_NOW,
    );
    expect(results.every((result) => !result.ok)).toBe(true);
    expect(results[0].reason).toContain("doesn't match");
    expect(draftFor(state, "bill-02").status).toBe("awaiting-signature");
  });

  it("rejects a token after the card's amount was changed", () => {
    const draft = draftFor(checked, "bill-02");
    const tampered: SessionState = { ...checked, drafts: checked.drafts.map((d) => (d.id === draft.id ? { ...d, amountCents: 1 } : d)) };
    const { results } = signDrafts(tampered, [{ draftId: draft.id, token: draft.token }], PAYMENTS_TEST_NOW);
    expect(results[0].ok).toBe(false);
  });

  it("refuses individual-tier drafts in a multi-item request, but signs the batch-tier ones", () => {
    const individual = draftFor(checked, "bill-01");
    const batch = draftFor(checked, "bill-02");
    expect(individual.signTier).toBe("individual");
    expect(batch.signTier).toBe("batch");
    const { state, results } = signDrafts(
      checked,
      [
        { draftId: individual.id, token: individual.token },
        { draftId: batch.id, token: batch.token },
      ],
      PAYMENTS_TEST_NOW,
    );
    expect(results[0]).toMatchObject({ ok: false, reason: expect.stringContaining("needs its own signature") });
    expect(results[1]).toEqual({ draftId: batch.id, ok: true });
    expect(draftFor(state, "bill-01").status).toBe("awaiting-signature");
    expect(draftFor(state, "bill-02").status).toBe("scheduled");
  });

  it("is idempotent: signing again is ok and changes nothing", () => {
    const draft = draftFor(checked, "bill-03");
    const once = signDrafts(checked, [{ draftId: draft.id, token: draft.token }], PAYMENTS_TEST_NOW).state;
    const twice = signDrafts(once, [{ draftId: draft.id, token: draft.token }], "2026-12-14T17:00:00.000Z");
    expect(twice.results).toEqual([{ draftId: draft.id, ok: true }]);
    expect(draftFor(twice.state, "bill-03").signedAt).toBe(PAYMENTS_TEST_NOW);
    expect(twice.state.audit).toHaveLength(once.audit.length);
  });

  it("refuses (and cancels) a draft whose account is no longer the vendor's account on file", () => {
    const draft = draftFor(checked, "bill-01");
    // A correctly signed card, but for an account that isn't Harbor's on file.
    const moved = { ...draft, accountFingerprint: "ffffffffffffffff" };
    const forged: PaymentDraft = { ...moved, token: signDraft(checked.id, moved) };
    const state: SessionState = { ...checked, drafts: checked.drafts.map((d) => (d.id === draft.id ? forged : d)) };
    const result = signDrafts(state, [{ draftId: forged.id, token: forged.token }], PAYMENTS_TEST_NOW);
    expect(result.results[0]).toMatchObject({ ok: false, reason: expect.stringContaining("no longer Harbor Mechanical Supply's account on file") });
    expect(draftFor(result.state, "bill-01").status).toBe("rejected");
  });

  it("refuses a draft whose bill is no longer ready", () => {
    const draft = draftFor(checked, "bill-01");
    const run = checked.runs["bill-01"];
    const state: SessionState = {
      ...checked,
      runs: { ...checked.runs, "bill-01": { ...run, report: { ...run.report, decision: { ...run.report.decision, lane: "blocked", signTier: null } } } },
    };
    const result = signDrafts(state, [{ draftId: draft.id, token: draft.token }], PAYMENTS_TEST_NOW);
    expect(result.results[0]).toMatchObject({ ok: false, reason: expect.stringContaining("no longer ready") });
  });

  it("reports an unknown draft id", () => {
    expect(signDrafts(checked, [{ draftId: "nope", token: "x" }], PAYMENTS_TEST_NOW).results[0]).toMatchObject({ ok: false });
  });
});

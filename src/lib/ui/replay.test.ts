import { describe, expect, it } from "vitest";
import type { Vendor } from "@/lib/domain/types";
import { verifyDraft } from "@/lib/platform/signing";
import { createDraftForReplayedRun, explainWhyReplayGetsNoDraft, relabelRunAsReplay } from "./replay";
import { HARBOR_FINGERPRINT, makeTestRun } from "./test-fixtures";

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
};

const NOW = "2026-12-14T12:00:00.000Z";

describe("createDraftForReplayedRun", () => {
  it("drafts the verified amount to the account on file, bound to this session", () => {
    const run = relabelRunAsReplay(makeTestRun("bill-01", { mode: "live" }), NOW);
    expect(run.mode).toBe("replay");
    const draft = createDraftForReplayedRun({ sessionId: "sess-a", run, vendor: harbor, nowIso: NOW, draftId: "draft-x" });
    expect(draft).toMatchObject({
      id: "draft-x",
      billId: "bill-01",
      vendorId: "v-harbor",
      amountCents: 841_200,
      accountFingerprint: HARBOR_FINGERPRINT,
      accountLast4: "4471",
      signTier: "individual",
      status: "awaiting-signature",
    });
    expect(verifyDraft("sess-a", draft!, draft!.token)).toBe(true);
    expect(verifyDraft("sess-b", draft!, draft!.token)).toBe(false);
  });

  it("refuses bills that aren't ready, unknown suppliers and accounts that aren't on file", () => {
    const blocked = makeTestRun("bill-06", { lane: "blocked" });
    expect(createDraftForReplayedRun({ sessionId: "s", run: blocked, vendor: harbor, nowIso: NOW })).toBeNull();
    expect(createDraftForReplayedRun({ sessionId: "s", run: makeTestRun("bill-01"), vendor: null, nowIso: NOW })).toBeNull();

    const otherAccount = makeTestRun("bill-01");
    otherAccount.report.accountFingerprint = "ffffffffffffffff";
    expect(explainWhyReplayGetsNoDraft(otherAccount, harbor)).toMatch(/isn't the one on file/);
    expect(createDraftForReplayedRun({ sessionId: "s", run: otherAccount, vendor: harbor, nowIso: NOW })).toBeNull();
  });
});

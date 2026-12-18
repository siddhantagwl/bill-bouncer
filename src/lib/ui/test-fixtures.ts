/**
 * Small, valid domain objects for the UI module's tests. Test-only: app code never imports this.
 */
import type { BillRun, Lane, PaymentDraft, SessionState } from "@/lib/domain/types";

export const HARBOR_FINGERPRINT = "a1b2c3d4e5f60718";

export function makeTestRun(billId: string, overrides: { lane?: Lane; amountCents?: number; mode?: BillRun["mode"]; usd?: number } = {}): BillRun {
  const lane = overrides.lane ?? "ready";
  return {
    billId,
    runId: `run-${billId}`,
    status: "done",
    mode: overrides.mode ?? "offline",
    startedAt: "2026-12-14T09:00:00.000Z",
    durationMs: 900,
    model: "offline:scripted",
    intake: {
      billId,
      sender: null,
      pdf: null,
      hiddenText: [],
      links: [],
      accounts: [],
      moneyAmountsCents: [],
      needsPerson: null,
      visibleTextChars: 0,
    },
    extracted: null,
    initialLane: lane,
    report: {
      vendorId: "v-harbor",
      vendorName: "Harbor Mechanical Supply",
      amountCents: overrides.amountCents ?? 841_200,
      accountFingerprint: null,
      accountLast4: null,
      checks: [],
      decision: { lane, reasons: [], signTier: lane === "ready" ? "individual" : null, poHold: false },
    },
    agent: { summary: "Test summary.", notes: [], trace: [], poMatch: null, vendorQuestion: null },
    cost: { inputTokens: 100, cachedInputTokens: 0, outputTokens: 20, usd: overrides.usd ?? 0 },
  };
}

export function makeTestDraft(
  billId: string,
  overrides: Partial<Pick<PaymentDraft, "status" | "amountCents" | "accountFingerprint" | "vendorId" | "signTier">> = {},
): PaymentDraft {
  return {
    id: `draft-${billId}`,
    billId,
    vendorId: overrides.vendorId ?? "v-harbor",
    vendorName: "Harbor Mechanical Supply",
    amountCents: overrides.amountCents ?? 841_200,
    accountFingerprint: overrides.accountFingerprint ?? HARBOR_FINGERPRINT,
    accountLast4: "4471",
    signTier: overrides.signTier ?? "individual",
    createdAt: "2026-12-14T09:00:00.000Z",
    status: overrides.status ?? "awaiting-signature",
    token: "test-token",
  };
}

export function makeTestSession(overrides: Partial<SessionState> = {}): SessionState {
  return {
    id: "test-session",
    createdAt: "2026-12-14T09:00:00.000Z",
    updatedAt: "2026-12-14T09:00:00.000Z",
    customBills: [],
    runs: {},
    drafts: [],
    calls: [],
    audit: [],
    ...overrides,
  };
}

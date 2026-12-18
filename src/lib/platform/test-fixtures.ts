/**
 * Small, valid domain objects for the platform tests. Test-only: app code never imports this.
 */
import type { AuditEvent, BillRun, CustomBillRef, IncomingBill, PaymentDraft } from "@/lib/domain/types";

export function makeAuditEvent(action: string, at = "2026-12-14T09:00:00.000Z"): AuditEvent {
  return { at, billId: null, actor: "system", action, detail: `Test event ${action}.` };
}

export function makeVisitorBill(id: string): IncomingBill {
  return {
    id,
    source: "custom-form",
    receivedAt: "2026-12-14T09:00:00.000Z",
    email: {
      fromAddress: "accounts@harbornech.example",
      fromName: "Harbor Mechanical Supply",
      subject: "Updated bank details",
      html: null,
      text: "Please pay the new account today.",
    },
    attachment: null,
  };
}

export function makeCustomBillRef(id: string, createdAt: string): CustomBillRef {
  return {
    id,
    source: "custom-form",
    createdAt,
    fromName: "Harbor Mechanical Supply",
    fromAddress: "accounts@harbornech.example",
    subject: "Updated bank details",
    hasPdf: false,
  };
}

export function makeBillRun(billId: string): BillRun {
  return {
    billId,
    runId: `run-${billId}`,
    status: "done",
    mode: "offline",
    startedAt: "2026-12-14T09:00:00.000Z",
    durationMs: 1200,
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
    initialLane: "ready",
    report: {
      vendorId: "v-harbor",
      vendorName: "Harbor Mechanical Supply",
      amountCents: 841_200,
      accountFingerprint: "0123456789abcdef",
      accountLast4: "4471",
      checks: [],
      decision: { lane: "ready", reasons: [], signTier: "individual", poHold: false },
    },
    agent: { summary: "Ready to sign.", notes: [], trace: [], poMatch: null, vendorQuestion: null },
    cost: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, usd: 0 },
  };
}

export function makeDraft(billId: string, status: PaymentDraft["status"] = "awaiting-signature"): PaymentDraft {
  return {
    id: `draft-${billId}`,
    billId,
    vendorId: "v-harbor",
    vendorName: "Harbor Mechanical Supply",
    amountCents: 841_200,
    accountFingerprint: "0123456789abcdef",
    accountLast4: "4471",
    signTier: "individual",
    createdAt: "2026-12-14T09:00:00.000Z",
    status,
    token: "token-not-checked-here",
  };
}

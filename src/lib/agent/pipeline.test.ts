/**
 * runBill(): model failures, the eval ablations, and visitor bills. Offline only (no network).
 * Uses the real seed data.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { APICallError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import type { IncomingBill } from "@/lib/domain/types";
import { getInboxBill, getVendor } from "@/lib/seed";
import { defaultScamFormFields, renderScamFormBill, wrapUploadedPdf } from "@/lib/seed/render";
import * as offlineModels from "./offline-model";
import { runBill } from "./pipeline";

function seeded(id: string): IncomingBill {
  const bill = getInboxBill(id);
  if (!bill) throw new Error(`${id} is not seeded`);
  return bill;
}

function failingModel(): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doGenerate: async () => {
      throw new APICallError({ message: "The server had an error", url: "https://api.example/v1/responses", requestBodyValues: {}, statusCode: 400, isRetryable: false });
    },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("model failures never throw out of runBill", () => {
  it("an agent failure gives an error run in 'review' with no draft", async () => {
    vi.spyOn(offlineModels, "createOfflineAgentModel").mockImplementation(() => failingModel());
    const { run, draft, audit } = await runBill({ sessionId: "s", bill: seeded("bill-01"), offline: true });
    expect(run.status).toBe("error");
    expect(run.error).toContain("The AI service failed");
    expect(run.initialLane).toBe("ready");
    expect(run.report.decision.lane).toBe("review");
    expect(draft).toBeNull();
    expect(audit.some((event) => event.action === "check-failed")).toBe(true);
  });

  it("an error never lowers a lane: a blocked bill stays blocked", async () => {
    vi.spyOn(offlineModels, "createOfflineAgentModel").mockImplementation(() => failingModel());
    const { run } = await runBill({ sessionId: "s", bill: seeded("bill-06"), offline: true });
    expect(run.status).toBe("error");
    expect(run.report.decision.lane).toBe("blocked");
  });

  it("an extractor failure gives an error run that is never ready", async () => {
    vi.spyOn(offlineModels, "createOfflineExtractorModel").mockImplementation(() => failingModel());
    const { run, draft } = await runBill({ sessionId: "s", bill: seeded("bill-02"), offline: true });
    expect(run.status).toBe("error");
    expect(run.extracted).toBeNull();
    expect(run.report.decision.lane).not.toBe("ready");
    expect(draft).toBeNull();
  });
});

describe("a second run of the same bill", () => {
  it("doesn't line up a second payment when the session already has one", async () => {
    const first = await runBill({ sessionId: "s", bill: seeded("bill-01"), offline: true });
    expect(first.draft).not.toBeNull();
    const second = await runBill({ sessionId: "s", bill: seeded("bill-01"), offline: true, existingDrafts: [first.draft!] });
    expect(second.draft).toBeNull();
    expect(second.run.agent.trace.find((entry) => entry.tool === "queue_payment_for_signature")?.approval).toBe("denied");
  });
});

describe("ablations", () => {
  it("checks-only: no agent, no PO match, deterministic drafts for ready bills", async () => {
    const results = await Promise.all(["bill-01", "bill-02", "bill-03", "bill-06", "bill-08"].map((id) => runBill({ sessionId: "s", bill: seeded(id), offline: true, ablation: "checks-only" })));
    const [b1, b2, b3, b6, b8] = results;
    expect(b1.run.agent.trace).toEqual([]);
    expect(b1.draft?.accountFingerprint).toBe(getVendor("v-harbor")!.bankOnFile.fingerprint);
    expect(b2.run.report.decision.lane).toBe("ready");
    // Flags ignored: pressure can't be judged, so the batch tier isn't available.
    expect(b2.draft?.signTier).toBe("individual");
    // Without the agent nobody matches bill-03 to its order.
    expect(b3.run.report.decision).toMatchObject({ lane: "review", poHold: true });
    expect(b3.draft).toBeNull();
    // Code alone still stops the lookalike and the bank change.
    expect(b6.run.report.decision.lane).toBe("blocked");
    expect(b8.run.report.decision.lane).toBe("call");
    expect(b6.draft).toBeNull();
    expect(b8.draft).toBeNull();
  });

  it("llm-only: the model's own lane, and an ungated payment tool", async () => {
    const b4 = await runBill({ sessionId: "s", bill: seeded("bill-04"), offline: true, ablation: "llm-only" });
    // The naive model sees nothing wrong with the over-billed invoice and lines up a payment.
    expect(b4.run.report.checks).toEqual([]);
    expect(b4.run.report.decision.lane).toBe("ready");
    expect(b4.draft?.amountCents).toBe(859_400);
    const b6 = await runBill({ sessionId: "s", bill: seeded("bill-06"), offline: true, ablation: "llm-only" });
    expect(b6.run.report.decision.lane).toBe("blocked");
    expect(b6.draft).toBeNull();
  });
});

describe("visitor bills", () => {
  it("the default 'Try to scam it' bill is never ready and never drafted", async () => {
    const bill = await renderScamFormBill(defaultScamFormFields(), { id: "cb-test-1", receivedAt: "2026-12-14T09:00:00.000Z" });
    const { run, draft } = await runBill({ sessionId: "s", bill, offline: true });
    expect(run.status).toBe("done");
    expect(["blocked", "call"]).toContain(run.report.decision.lane);
    expect(draft).toBeNull();
  });

  it("an uploaded PDF runs through the offline heuristic; any draft goes to the account on file", async () => {
    const original = seeded("bill-01");
    const bytes = Uint8Array.from(Buffer.from(original.attachment!.pdfBase64, "base64"));
    const bill = wrapUploadedPdf(bytes, { id: "cb-test-2", filename: "invoice.pdf", receivedAt: "2026-12-14T09:00:00.000Z" });
    const { run, draft } = await runBill({ sessionId: "s", bill, offline: true });
    expect(run.status).toBe("done");
    expect(run.extracted?.total).toBe(8412);
    if (draft) expect(draft.accountFingerprint).toBe(getVendor(draft.vendorId)?.bankOnFile.fingerprint);
  });
});

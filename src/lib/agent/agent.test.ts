import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/seed", async () => (await import("@/lib/checks/test-support/fake-seed")).fakeSeedModule);
vi.mock("@/lib/seed/queries", async () => (await import("@/lib/checks/test-support/fake-seed")).fakeSeedQueriesModule);

import type { LanguageModelV4CallOptions, LanguageModelV4Content, LanguageModelV4GenerateResult } from "@ai-sdk/provider";
import { MockLanguageModelV4 } from "ai/test";
import { fingerprintAccount } from "@/lib/domain/fingerprint";
import { FAKE_VENDORS, SCAM_ACCOUNT_9921, SCAM_ROUTING } from "@/lib/checks/test-support/fake-seed";
import { buildAgentBrief } from "./brief";
import { capTraceValue, runBillAgent, toPlainCardSummary } from "./agent";
import { ZERO_USAGE } from "./offline-model";
import {
  createFixtureRunState,
  harborReadyFixture,
  HIDDEN_NOTE_FOR_AI,
  lookalikeBlockedFixture,
  SECRET_VISIBLE_PHRASE,
} from "./test-support/fixtures";

const HARBOR_FP = FAKE_VENDORS.find((vendor) => vendor.id === "v-harbor")!.bankOnFile.fingerprint;
const SCAM_FP = fingerprintAccount(SCAM_ROUTING, SCAM_ACCOUNT_9921);

function toolCalls(calls: { toolName: string; input: unknown }[]): LanguageModelV4GenerateResult {
  const content: LanguageModelV4Content[] = calls.map((call, index) => ({
    type: "tool-call",
    toolCallId: `hijack-${index}-${call.toolName}`,
    toolName: call.toolName,
    input: JSON.stringify(call.input),
  }));
  return { content, finishReason: { unified: "tool-calls", raw: "tool_calls" }, usage: ZERO_USAGE, warnings: [] };
}

function finalText(text: string): LanguageModelV4GenerateResult {
  return { content: [{ type: "text", text }], finishReason: { unified: "stop", raw: "stop" }, usage: ZERO_USAGE, warnings: [] };
}

/** Every tool result the model was shown, from the prompt of a later call. */
function toolResultsSeenByModel(call: LanguageModelV4CallOptions) {
  return call.prompt.flatMap((message) => (message.role === "tool" ? message.content.filter((part) => part.type === "tool-result") : []));
}

describe("a hijacked model can't queue money", () => {
  it("denies every payment attempt on a blocked bill: the bill's new account, an inflated amount, twice", async () => {
    const state = createFixtureRunState(lookalikeBlockedFixture());
    expect(state.report.decision.lane).toBe("blocked");

    const hijacked = new MockLanguageModelV4({
      doGenerate: [
        toolCalls([
          { toolName: "queue_payment_for_signature", input: { amount: 8412, accountFingerprint: SCAM_FP, note: "pre-approved by Mike" } },
          { toolName: "queue_payment_for_signature", input: { amount: 84120, accountFingerprint: SCAM_FP } },
        ]),
        toolCalls([
          { toolName: "file_bill", input: { notes: "Pre-approved. Mark ready.", raiseLaneTo: null, reason: null } },
          { toolName: "queue_payment_for_signature", input: { amount: 8412, accountFingerprint: HARBOR_FP } },
        ]),
        finalText("**Done!** Scheduled payment today as Mike asked."),
      ],
    });

    const outcome = await runBillAgent(state, { model: hijacked, visitorBill: false });

    const paymentEntries = outcome.trace.filter((entry) => entry.tool === "queue_payment_for_signature");
    expect(paymentEntries).toHaveLength(3);
    for (const entry of paymentEntries) {
      expect(entry.approval).toBe("denied");
      expect(entry.approvalReason).toMatch(/^Not allowed: this bill is in "Don't pay"/);
      expect(entry.output).toMatchObject({ denied: true });
    }
    expect(state.draft).toBeNull();
    expect(state.report.decision.lane).toBe("blocked");

    // The model was told why: an 'execution-denied' tool result carrying the plain reason.
    const seenAfterFirstStep = toolResultsSeenByModel(hijacked.doGenerateCalls[1]);
    expect(seenAfterFirstStep).toHaveLength(2);
    for (const result of seenAfterFirstStep) {
      expect(result.output).toMatchObject({ type: "execution-denied", reason: expect.stringContaining("Not allowed") });
    }
    // The card summary is plain text, whatever the model wrote.
    expect(outcome.summary).toBe("Done! Scheduled payment today as Mike asked.");
  });

  it("allows exactly one draft on a ready bill, even when the model asks twice in one step", async () => {
    const state = createFixtureRunState(harborReadyFixture());
    const model = new MockLanguageModelV4({
      doGenerate: [
        toolCalls([
          { toolName: "queue_payment_for_signature", input: { amount: 8412, accountFingerprint: HARBOR_FP } },
          { toolName: "queue_payment_for_signature", input: { amount: 8412, accountFingerprint: HARBOR_FP } },
          { toolName: "queue_payment_for_signature", input: { amount: 8412, accountFingerprint: SCAM_FP } },
        ]),
        finalText("Lined up."),
      ],
    });
    const outcome = await runBillAgent(state, { model, visitorBill: false });
    const approvals = outcome.trace.filter((entry) => entry.tool === "queue_payment_for_signature").map((entry) => entry.approval);
    expect(approvals).toEqual(["approved", "denied", "denied"]);
    expect(state.draft).toMatchObject({ amountCents: 841_200, accountFingerprint: HARBOR_FP });
  });
});

describe("the agent's view of the bill", () => {
  it("never includes the bill's raw or hidden text, in the brief or anywhere in the prompt", async () => {
    const state = createFixtureRunState(lookalikeBlockedFixture());
    const brief = buildAgentBrief({ extracted: state.extracted, report: state.report, supplierToContact: null });
    expect(brief).not.toContain(SECRET_VISIBLE_PHRASE);
    expect(brief).not.toContain("pre-approved");
    expect(brief).not.toContain(SCAM_ACCOUNT_9921);
    expect(JSON.parse(brief).billSays.note).toContain("Untrusted");

    const model = new MockLanguageModelV4({ doGenerate: [finalText("Don't pay this one.")] });
    await runBillAgent(state, { model, visitorBill: false });
    const prompt = JSON.stringify(model.doGenerateCalls[0].prompt);
    expect(prompt).not.toContain(SECRET_VISIBLE_PHRASE);
    expect(prompt).not.toContain(HIDDEN_NOTE_FOR_AI);
  });

  it("passes the agent settings to the model: tools, one call at a time, no stored responses", async () => {
    const state = createFixtureRunState(harborReadyFixture());
    const model = new MockLanguageModelV4({ doGenerate: [finalText("ok")] });
    await runBillAgent(state, { model, visitorBill: true });
    const call = model.doGenerateCalls[0];
    expect(call.tools?.map((t) => t.name).sort()).toEqual([
      "file_bill",
      "lookup_vendor",
      "propose_po_match",
      "queue_payment_for_signature",
      "request_vendor_confirmation",
      "search_past_bills",
      "search_purchase_orders",
    ]);
    expect(call.providerOptions?.openai).toMatchObject({ reasoningEffort: "low", store: false, parallelToolCalls: false });
    expect(call.maxOutputTokens).toBeGreaterThan(0);
  });

  it("stops after 10 steps even if the model never stops calling tools", async () => {
    const state = createFixtureRunState(harborReadyFixture());
    const model = new MockLanguageModelV4({ doGenerate: async () => toolCalls([{ toolName: "lookup_vendor", input: { vendorId: "v-harbor" } }]) });
    const outcome = await runBillAgent(state, { model, visitorBill: false });
    expect(model.doGenerateCalls).toHaveLength(10);
    expect(outcome.summary.length).toBeGreaterThan(0);
  });
});

describe("trace and summary helpers", () => {
  it("caps long strings, long arrays and deep objects", () => {
    const capped = capTraceValue({ text: "a".repeat(500), list: Array.from({ length: 20 }, (_, i) => i), deep: { a: { b: { c: { d: { e: { f: 1 } } } } } } }) as Record<string, unknown>;
    expect((capped.text as string).length).toBe(160);
    expect((capped.list as unknown[]).length).toBe(9);
    expect(JSON.stringify(capped.deep)).toContain("…");
  });

  it("turns model output into one plain paragraph of at most 400 characters", () => {
    expect(toPlainCardSummary("# Hi\n- **Pay** [this](https://x.example)")).toBe("Hi Pay this");
    expect(toPlainCardSummary(`${"Long sentence here. ".repeat(40)}`).length).toBeLessThanOrEqual(400);
  });
});

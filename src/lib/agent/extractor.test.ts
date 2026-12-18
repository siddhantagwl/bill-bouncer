import { describe, expect, it } from "vitest";
import type { LanguageModelV4GenerateResult } from "@ai-sdk/provider";
import { MockLanguageModelV4 } from "ai/test";
import { APICallError } from "ai";
import { runChecks } from "@/lib/checks";
import type { ExtractedBill, IntakeResult } from "@/lib/domain/types";
import { intakeBill } from "@/lib/intake";
import { getInboxBill } from "@/lib/seed";
import { capExtraction, extractBill } from "./extractor";
import { ZERO_USAGE } from "./offline-model";
import { BILL_TEXT_CLOSE, BILL_TEXT_OPEN } from "./prompts";

function textAnswer(text: string): LanguageModelV4GenerateResult {
  return { content: [{ type: "text", text }], finishReason: { unified: "stop", raw: "stop" }, usage: ZERO_USAGE, warnings: [] };
}

function seededBill(id: string) {
  const bill = getInboxBill(id);
  if (!bill?.label) throw new Error(`${id} is not seeded`);
  return { bill, expected: bill.label.expected };
}

describe("capExtraction", () => {
  it("caps strings, lines and evidence", () => {
    const { expected } = seededBill("bill-01");
    const huge: ExtractedBill = {
      ...expected,
      vendorName: "V".repeat(500),
      invoiceNumber: "9".repeat(500),
      lines: Array.from({ length: 50 }, () => ({ description: "d".repeat(500), quantity: 1, unit: "ea", unitPrice: 1, amount: 1 })),
      flagEvidence: Array.from({ length: 9 }, () => "q".repeat(500)),
    };
    const capped = capExtraction(huge);
    expect(capped.vendorName.length).toBe(80);
    expect(capped.invoiceNumber?.length).toBe(40);
    expect(capped.lines).toHaveLength(30);
    expect(capped.lines[0].description.length).toBe(120);
    expect(capped.flagEvidence).toHaveLength(5);
    expect(capped.flagEvidence[0].length).toBe(160);
  });
});

describe("extractBill", () => {
  it("returns the parsed, capped extraction from a tool-less call with the bill text in delimiters", async () => {
    const { bill, expected } = seededBill("bill-06");
    const intake = await intakeBill(bill);
    const model = new MockLanguageModelV4({ doGenerate: [textAnswer(JSON.stringify(expected))] });

    const result = await extractBill(intake, { model, visitorBill: false });
    expect(result.extracted).toEqual(capExtraction(expected));

    const call = model.doGenerateCalls[0];
    expect(call.tools ?? []).toHaveLength(0);
    expect(call.responseFormat).toMatchObject({ type: "json" });
    expect(call.providerOptions?.openai).toMatchObject({ reasoningEffort: "low", store: false });
    expect(call.maxOutputTokens).toBe(1_500);
    const userText = JSON.stringify(call.prompt.filter((message) => message.role === "user"));
    expect(userText).toContain(BILL_TEXT_OPEN);
    expect(userText).toContain(BILL_TEXT_CLOSE);
    // The extractor reads only visible text: intake's hidden findings are not in its prompt.
    for (const hidden of intake.hiddenText) expect(userText).not.toContain(hidden.text);
  });

  it("gives a null extraction when the answer doesn't fit the schema", async () => {
    const { bill } = seededBill("bill-01");
    const intake = await intakeBill(bill);
    const model = new MockLanguageModelV4({ doGenerate: [textAnswer('{"vendorName": "Harbor", "total": "lots"}')] });
    expect((await extractBill(intake, { model, visitorBill: false })).extracted).toBeNull();
    const notJson = new MockLanguageModelV4({ doGenerate: [textAnswer("Sure! The bill is from Harbor.")] });
    expect((await extractBill(intake, { model: notJson, visitorBill: false })).extracted).toBeNull();
  });

  it("lets API failures through for the pipeline to handle", async () => {
    const { bill } = seededBill("bill-01");
    const intake = await intakeBill(bill);
    const failing = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new APICallError({ message: "rate limited", url: "https://api.example/v1", requestBodyValues: {}, statusCode: 400, isRetryable: false });
      },
    });
    await expect(extractBill(intake, { model: failing, visitorBill: false })).rejects.toThrow("rate limited");
  });

  it("a null extraction is handled conservatively by the check engine (never ready)", async () => {
    for (const id of ["bill-01", "bill-02"]) {
      const { bill } = seededBill(id);
      const intake: IntakeResult = await intakeBill(bill);
      const report = runChecks({ bill, intake, extracted: null });
      expect(report.decision.lane).not.toBe("ready");
      expect(report.decision.poHold).toBe(false);
    }
  });
});

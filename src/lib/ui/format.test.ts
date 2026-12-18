import { describe, expect, it } from "vitest";
import type { AuditEvent, InboxItem } from "@/lib/domain/types";
import {
  buildChecklistRows,
  describeBudgetMeter,
  findUncheckedBillIds,
  formatCalendarDate,
  formatTraceValue,
  groupInboxByLane,
  humanizeAuditAction,
  listCheckQuestions,
  pdfEmbedUrl,
  progressStepIndex,
  sortAuditNewestFirst,
} from "./format";
import { makeTestRun } from "./test-fixtures";

function item(id: string): InboxItem {
  return { id, source: "seed", receivedAt: "2026-12-08T10:00:00.000Z", fromName: id, fromAddress: null, subject: id, hasPdf: false, pdfUrl: null };
}

describe("groupInboxByLane", () => {
  it("puts unchecked bills first, then lanes in display order, dropping empty groups", () => {
    const inbox = ["a", "b", "c", "d", "e"].map(item);
    const runs = {
      a: makeTestRun("a", { lane: "blocked" }),
      b: makeTestRun("b", { lane: "ready" }),
      d: makeTestRun("d", { lane: "call" }),
    };
    const groups = groupInboxByLane(inbox, runs);
    expect(groups.map((g) => g.key)).toEqual(["unchecked", "ready", "call", "blocked"]);
    expect(groups[0].items.map((i) => i.id)).toEqual(["c", "e"]);
    expect(findUncheckedBillIds(inbox, runs)).toEqual(["c", "e"]);
  });
});

describe("buildChecklistRows", () => {
  it("always returns nine rows, pending before a run", () => {
    const rows = buildChecklistRows(undefined);
    expect(rows).toHaveLength(9);
    expect(rows.every((row) => row.status === "pending")).toBe(true);
    expect(rows[0].question).toBe("Is this a supplier we use?");
  });

  it("fills in results from the run in the fixed order", () => {
    const run = makeTestRun("x");
    run.report.checks = [
      { id: "no-pressure", question: "Any pressure or impersonation?", status: "warn", detail: "Asks to pay today.", ruleId: "R-PRESSURE" },
      { id: "known-supplier", question: "Is this a supplier we use?", status: "pass", detail: "Harbor.", ruleId: "R-VENDOR-1" },
    ];
    const rows = buildChecklistRows(run);
    expect(rows).toHaveLength(9);
    expect(rows[0]).toMatchObject({ id: "known-supplier", status: "pass" });
    expect(rows[8]).toMatchObject({ id: "no-pressure", status: "warn", ruleId: "R-PRESSURE" });
    expect(rows[1].status).toBe("pending");
  });
});

describe("describeBudgetMeter", () => {
  it("clamps the bar and writes a readable label", () => {
    expect(describeBudgetMeter({ spentUsd: 0.25, capUsd: 1, replayMode: false, exhausted: false })).toEqual({
      percentUsed: 25,
      label: "$0.25 of today's $1.00 AI budget used",
    });
    expect(describeBudgetMeter({ spentUsd: 3, capUsd: 1, replayMode: true, exhausted: true }).percentUsed).toBe(100);
    expect(describeBudgetMeter({ spentUsd: 0, capUsd: 0, replayMode: true, exhausted: true }).percentUsed).toBe(100);
  });
});

describe("audit helpers", () => {
  it("humanizes action ids", () => {
    expect(humanizeAuditAction("payment-drafted")).toBe("Payment drafted");
    expect(humanizeAuditAction("")).toBe("Event");
  });

  it("sorts newest first and keeps later-written events first on ties", () => {
    const events: AuditEvent[] = [
      { at: "2026-12-14T09:00:00.000Z", billId: null, actor: "system", action: "a", detail: "" },
      { at: "2026-12-14T10:00:00.000Z", billId: null, actor: "system", action: "b", detail: "" },
      { at: "2026-12-14T10:00:00.000Z", billId: null, actor: "system", action: "c", detail: "" },
    ];
    expect(sortAuditNewestFirst(events).map((e) => e.action)).toEqual(["c", "b", "a"]);
  });
});

describe("misc", () => {
  it("maps progress to a step index", () => {
    expect(progressStepIndex("waiting")).toBe(0);
    expect(progressStepIndex("done")).toBe(3);
    expect(progressStepIndex("failed")).toBe(3);
  });

  it("formats calendar dates without shifting the day", () => {
    expect(formatCalendarDate("2026-12-14")).toBe("Dec 14, 2026");
  });

  it("caps long trace values", () => {
    expect(formatTraceValue({ a: 1 })).toBe('{\n  "a": 1\n}');
    expect(formatTraceValue("x".repeat(50), 10)).toMatch(/^x{10}\n… \(40 more characters\)$/);
  });
});

describe("listCheckQuestions", () => {
  it("lists the nine questions once, in the order the cards use", () => {
    const questions = listCheckQuestions();
    expect(questions).toHaveLength(9);
    expect(questions.map((entry) => entry.id)).toEqual(buildChecklistRows(undefined).map((row) => row.id));
    expect(questions[0].question).toBe("Is this a supplier we use?");
  });
});

describe("pdfEmbedUrl", () => {
  it("opens the embedded PDF fitted to the pane's width", () => {
    expect(pdfEmbedUrl("/api/bills/bill-01/pdf")).toBe("/api/bills/bill-01/pdf#view=FitH");
    expect(pdfEmbedUrl("/api/bills/bill-01/pdf#page=2")).toBe("/api/bills/bill-01/pdf#view=FitH");
  });
});

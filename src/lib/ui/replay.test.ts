import { describe, expect, it } from "vitest";
import { relabelRunAsReplay, replayAuditEvents } from "./replay";
import { makeTestDraft, makeTestRun } from "./test-fixtures";

const NOW = "2026-12-14T12:00:00.000Z";

describe("relabelRunAsReplay", () => {
  it("marks the stored live run as a replay started now, leaving the findings as they were", () => {
    const stored = makeTestRun("bill-01", { mode: "live" });
    const run = relabelRunAsReplay(stored, NOW);
    expect(run).toMatchObject({ mode: "replay", startedAt: NOW, billId: "bill-01" });
    expect(run.report).toBe(stored.report);
  });
});

describe("replayAuditEvents", () => {
  it("says the result is a replay, and records the payment when one was lined up", () => {
    const run = makeTestRun("bill-01", { mode: "replay" });
    expect(replayAuditEvents(run, null, NOW).map((event) => event.action)).toEqual(["check-replayed"]);
    const withDraft = replayAuditEvents(run, makeTestDraft("bill-01"), NOW);
    expect(withDraft.map((event) => event.action)).toEqual(["check-replayed", "payment-drafted"]);
    expect(withDraft[1].detail).toContain("ending 4471");
  });
});

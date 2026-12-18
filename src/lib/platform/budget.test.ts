import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeBudgetView, dayKey, getBudget, recordSpend } from "./budget";
import { resetConfigCache } from "./config";
import { getStore, resetStoreForTests } from "./store";

describe("dayKey", () => {
  it("is the UTC calendar day", () => {
    expect(dayKey(new Date("2026-12-14T00:00:00.000Z"))).toBe("2026-12-14");
    expect(dayKey(new Date("2026-12-14T23:59:59.999Z"))).toBe("2026-12-14");
    // 8 pm in New York is already the next day in UTC.
    expect(dayKey(new Date("2026-12-14T20:00:00-05:00"))).toBe("2026-12-15");
  });

  it("defaults to now", () => {
    expect(dayKey()).toBe(new Date().toISOString().slice(0, 10));
  });
});

describe("computeBudgetView thresholds", () => {
  it.each([
    [0, false, false],
    [0.69, false, false],
    [0.7, true, false],
    [0.99, true, false],
    [1, true, true],
    [1.5, true, true],
  ])("spent $%s of $1.00 (replay at 70%%): replay %s, exhausted %s", (spent, replayMode, exhausted) => {
    expect(computeBudgetView(spent, 1, 0.7)).toEqual({ spentUsd: spent, capUsd: 1, replayMode, exhausted });
  });

  it("treats a $0 cap as exhausted (a kill switch)", () => {
    expect(computeBudgetView(0, 0, 0.7)).toMatchObject({ replayMode: true, exhausted: true });
  });

  it("rounds the displayed spend but compares the exact value", () => {
    const view = computeBudgetView(0.1 + 0.2 + 0.4, 1, 0.7);
    expect(view.spentUsd).toBe(0.7);
    expect(view.replayMode).toBe(true);
  });
});

describe("getBudget / recordSpend", () => {
  beforeEach(() => {
    resetConfigCache();
    resetStoreForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    resetConfigCache();
    resetStoreForTests();
  });

  it("starts the day at zero against the default $1.00 cap", async () => {
    expect(await getBudget()).toEqual({ spentUsd: 0, capUsd: 1, replayMode: false, exhausted: false });
  });

  it("accumulates spend into replay mode and then exhaustion", async () => {
    expect(await recordSpend(0.25)).toMatchObject({ spentUsd: 0.25, replayMode: false, exhausted: false });
    expect(await recordSpend(0.5)).toMatchObject({ spentUsd: 0.75, replayMode: true, exhausted: false });
    expect(await recordSpend(0.25)).toMatchObject({ spentUsd: 1, replayMode: true, exhausted: true });
    expect(await getBudget()).toMatchObject({ spentUsd: 1, exhausted: true });
  });

  it("ignores zero, negative and non-numeric amounts", async () => {
    await recordSpend(0.1);
    for (const amount of [0, -0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect((await recordSpend(amount)).spentUsd).toBe(0.1);
    }
    expect(await getStore().getSpend(dayKey())).toBe(0.1);
  });

  it("uses the configured cap and replay fraction", async () => {
    vi.stubEnv("DAILY_BUDGET_USD", "2");
    vi.stubEnv("REPLAY_AT_FRACTION", "0.5");
    resetConfigCache();
    expect(await recordSpend(0.99)).toMatchObject({ capUsd: 2, replayMode: false });
    expect(await recordSpend(0.01)).toMatchObject({ capUsd: 2, replayMode: true, exhausted: false });
  });

  it("starts a new counter on the next UTC day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-14T23:59:00.000Z"));
    await recordSpend(0.9);
    expect((await getBudget()).exhausted).toBe(false);
    expect((await getBudget()).replayMode).toBe(true);

    vi.setSystemTime(new Date("2026-12-15T00:01:00.000Z"));
    expect(await getBudget()).toMatchObject({ spentUsd: 0, replayMode: false });
  });
});

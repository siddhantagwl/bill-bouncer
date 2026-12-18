/**
 * App-level daily dollar cap (the primary spend control; the OpenAI project limit is only a backstop).
 * OWNER: platform module.
 *
 * Spend is one global counter per UTC day (store key bb:spend:<YYYY-MM-DD>).
 * - replayMode: spent >= cap * REPLAY_AT_FRACTION (seeded bills replay their latest live run)
 * - exhausted:  spent >= cap (no more live runs today)
 */
import type { BudgetView } from "@/lib/domain/types";
import { getConfig } from "./config";
import { getStore } from "./store";

/** UTC 'YYYY-MM-DD'. */
export function dayKey(d: Date = new Date()): string {
  return d.toISOString().slice(0, 10);
}

/** Pure: the public meter for a given spend, cap and replay threshold. */
export function computeBudgetView(spentUsd: number, capUsd: number, replayAtFraction: number): BudgetView {
  return {
    // Rounded to a millionth of a dollar for display; the thresholds use the exact value.
    spentUsd: Math.round(spentUsd * 1e6) / 1e6,
    capUsd,
    replayMode: spentUsd >= capUsd * replayAtFraction,
    exhausted: spentUsd >= capUsd,
  };
}

function budgetViewForSpend(spentUsd: number): BudgetView {
  const { dailyBudgetUsd, replayAtFraction } = getConfig();
  return computeBudgetView(spentUsd, dailyBudgetUsd, replayAtFraction);
}

export async function getBudget(): Promise<BudgetView> {
  return budgetViewForSpend(await getStore().getSpend(dayKey()));
}

/** Adds a run's cost to today's counter and returns the updated view. Zero, negative or non-numbers are ignored. */
export async function recordSpend(usd: number): Promise<BudgetView> {
  if (!Number.isFinite(usd) || usd <= 0) return getBudget();
  return budgetViewForSpend(await getStore().addSpend(dayKey(), usd));
}

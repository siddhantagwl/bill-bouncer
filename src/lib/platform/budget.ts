/**
 * App-level daily dollar cap (the primary spend control; the OpenAI project limit is only a backstop).
 * OWNER: platform module.
 *
 * Spend is one global counter per UTC day (store key bb:spend:<YYYY-MM-DD>).
 * - replayMode: spent >= cap * REPLAY_AT_FRACTION (seeded bills replay their latest live run)
 * - exhausted:  spent >= cap (no more live runs today)
 *
 * A live run takes many seconds and its cost is only known at the end, so the check route
 * RESERVES the worst case of one run before it starts (reserveLiveRunSpend: one atomic increment,
 * taken back at once if it would pass the cap) and settles to the real cost afterwards
 * (settleLiveRunSpend). However many runs start at the same moment, the reserved total never
 * passes the cap.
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

export type LiveRunReservation = { ok: true; reservedUsd: number; dayKey: string } | { ok: false };

/**
 * Atomically adds `worstCaseUsd` to today's counter before a live run. If that takes the day past
 * the cap, the amount is taken back and the run must not go live ({ ok: false }).
 */
export async function reserveLiveRunSpend(worstCaseUsd: number): Promise<LiveRunReservation> {
  if (!Number.isFinite(worstCaseUsd) || worstCaseUsd <= 0) throw new Error("A live run's reservation must be a positive number of US dollars.");
  const store = getStore();
  const day = dayKey();
  const total = await store.addSpend(day, worstCaseUsd);
  if (total > getConfig().dailyBudgetUsd) {
    await store.addSpend(day, -worstCaseUsd);
    return { ok: false };
  }
  return { ok: true, reservedUsd: worstCaseUsd, dayKey: day };
}

/** After the run: replaces the reservation with the run's real cost (on the day it was reserved). */
export async function settleLiveRunSpend(reservation: Extract<LiveRunReservation, { ok: true }>, actualUsd: number): Promise<void> {
  const actual = Number.isFinite(actualUsd) && actualUsd > 0 ? actualUsd : 0;
  const adjustment = actual - reservation.reservedUsd;
  if (adjustment !== 0) await getStore().addSpend(reservation.dayKey, adjustment);
}

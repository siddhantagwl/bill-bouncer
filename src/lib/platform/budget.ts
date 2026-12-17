/**
 * App-level daily dollar cap (the primary spend control; the OpenAI project limit is only a backstop).
 * OWNER: platform module.
 */
import type { BudgetView } from "@/lib/domain/types";

/** UTC 'YYYY-MM-DD'. */
export function dayKey(_d?: Date): string {
  throw new Error("not implemented: platform.dayKey");
}

export async function getBudget(): Promise<BudgetView> {
  throw new Error("not implemented: platform.getBudget");
}

/** Adds a run's cost to today's counter and returns the updated view. */
export async function recordSpend(_usd: number): Promise<BudgetView> {
  throw new Error("not implemented: platform.recordSpend");
}

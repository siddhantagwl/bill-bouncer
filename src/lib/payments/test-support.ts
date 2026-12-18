/**
 * TEST SUPPORT ONLY. A session holding real offline runs of seeded inbox bills, as the route
 * handlers would persist them.
 */
import { runBill } from "@/lib/agent/pipeline";
import type { SessionState } from "@/lib/domain/types";
import { emptySession } from "@/lib/platform/store";
import { getInboxBill } from "@/lib/seed";

export const PAYMENTS_TEST_SESSION_ID = "sess-payments-test";
export const PAYMENTS_TEST_NOW = "2026-12-14T16:00:00.000Z";

export async function sessionWithCheckedInboxBills(billIds: string[]): Promise<SessionState> {
  let state = emptySession(PAYMENTS_TEST_SESSION_ID, "2026-12-14T15:00:00.000Z");
  for (const id of billIds) {
    const bill = getInboxBill(id);
    if (!bill) throw new Error(`${id} is not seeded`);
    const result = await runBill({ sessionId: state.id, bill, offline: true, runId: `run-${id}`, now: () => new Date("2026-12-14T15:00:00.000Z") });
    state = {
      ...state,
      runs: { ...state.runs, [id]: result.run },
      drafts: result.draft ? [...state.drafts, result.draft] : state.drafts,
      audit: [...state.audit, ...result.audit],
    };
  }
  return state;
}

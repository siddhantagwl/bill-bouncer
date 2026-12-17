/**
 * Builds what the browser sees from the session state. OWNER: UI module.
 */
import type { BudgetView, SessionState, SessionView } from "@/lib/domain/types";

export function buildSessionView(_state: SessionState, _opts: { budget: BudgetView; offline: boolean }): SessionView {
  throw new Error("not implemented: view.buildSessionView");
}

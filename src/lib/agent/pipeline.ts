/**
 * One bill, one short run: intake -> tool-less extractor -> check engine -> tool-using agent ->
 * re-check. OWNER: agent module.
 */
import type { Ablation, IncomingBill, RunBillResult } from "@/lib/domain/types";

export interface RunBillOptions {
  sessionId: string;
  bill: IncomingBill;
  /** Scripted extractor + agent (MockLanguageModelV4), $0. Used when there is no model key, in tests, and in offline evals. */
  offline: boolean;
  /** Default 'both'. The others exist for the eval ablation. */
  ablation?: Ablation;
  /** Overrides for deterministic tests/evals. */
  runId?: string;
  now?: () => Date;
}

export async function runBill(_opts: RunBillOptions): Promise<RunBillResult> {
  throw new Error("not implemented: agent.runBill");
}

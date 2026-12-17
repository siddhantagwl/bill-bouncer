/**
 * Loads the labeled eval sets from evals/data/*.json with node:fs.
 * Used by the eval harness and tests only. App code must not import this module.
 * OWNER: seed module.
 */
import type { IncomingBill } from "@/lib/domain/types";

export type EvalSetName = "labeled" | "clean-month";

export function loadEvalSet(_name: EvalSetName): IncomingBill[] {
  throw new Error("not implemented: seed.evals.loadEvalSet");
}

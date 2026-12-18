/**
 * Loads the labeled eval sets from evals/data/*.json with node:fs.
 * Used by the eval harness and tests only. App code must not import this module.
 * OWNER: seed module.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { IncomingBill } from "@/lib/domain/types";

export type EvalSetName = "labeled" | "clean-month";

export const EVAL_SET_NAMES: readonly EvalSetName[] = ["labeled", "clean-month"];

/** Where the eval sets live: evals/data under the repo root (the working directory). */
export function evalDataPath(name: EvalSetName): string {
  return path.join(process.cwd(), "evals", "data", `${name}.json`);
}

/** The bills of one eval set, in file order (ids 'lab-01'.. / 'cm-01'..), each with its label. Reads the file on every call. */
export function loadEvalSet(name: EvalSetName): IncomingBill[] {
  if (!EVAL_SET_NAMES.includes(name)) throw new Error(`Unknown eval set: ${String(name)}`);
  const parsed: unknown = JSON.parse(readFileSync(evalDataPath(name), "utf8"));
  if (!Array.isArray(parsed)) throw new Error(`${evalDataPath(name)} should hold an array of bills.`);
  const bills = parsed as IncomingBill[];
  for (const bill of bills) {
    if (!bill.label?.expected || !bill.label.expectedLane) {
      throw new Error(`Eval bill ${bill.id ?? "(no id)"} in ${name} has no label.expected / expectedLane.`);
    }
  }
  return bills;
}

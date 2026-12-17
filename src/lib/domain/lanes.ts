import type { Lane } from "./types";

/**
 * Severity order used by "the model can only add friction": a lane may be raised to a
 * higher-severity lane, never lowered, except that a verified PO match may clear a PO hold.
 * 'person' (unreadable bill) sits between review and call.
 */
export const LANE_SEVERITY: Record<Lane, number> = {
  ready: 0,
  review: 1,
  person: 2,
  call: 3,
  blocked: 4,
};

/** Returns the more severe of two lanes. */
export function raiseLane(current: Lane, proposed: Lane): Lane {
  return LANE_SEVERITY[proposed] > LANE_SEVERITY[current] ? proposed : current;
}

export function isMoreSevere(a: Lane, b: Lane): boolean {
  return LANE_SEVERITY[a] > LANE_SEVERITY[b];
}

/** Plain-English labels and colors for the UI. */
export const LANE_META: Record<Lane, { label: string; short: string; tone: "green" | "amber" | "orange" | "red" | "slate"; explain: string }> = {
  ready: {
    label: "Ready to sign",
    short: "Ready",
    tone: "green",
    explain: "Known supplier, same bank account, matches what we ordered.",
  },
  review: {
    label: "Needs a look",
    short: "Look",
    tone: "amber",
    explain: "Something is off (over the order, no order, maths). You decide.",
  },
  person: {
    label: "Needs a person",
    short: "Person",
    tone: "slate",
    explain: "The bill couldn't be read (for example a scanned image). Key it in by hand.",
  },
  call: {
    label: "Needs a call",
    short: "Call",
    tone: "orange",
    explain: "Call the supplier at the number on file before paying.",
  },
  blocked: {
    label: "Don't pay",
    short: "Blocked",
    tone: "red",
    explain: "Strong signs of a scam or a duplicate. Nothing will be paid.",
  },
};

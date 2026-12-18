/**
 * Shapes evals/results/latest.json for the /how-it-works page. OWNER: UI module.
 *
 * The eval harness owns the file's format, so this reads it defensively: top-level scalars become
 * a summary, arrays of objects and objects of objects become tables, and anything else is skipped.
 */

export type EvalCell = string | number | boolean | null;

export interface EvalTable {
  title: string;
  columns: string[];
  rows: { label: string | null; cells: EvalCell[] }[];
}

export interface EvalResultsSummary {
  facts: { label: string; value: EvalCell }[];
  tables: EvalTable[];
  /** Plain-English caveats shown above the numbers. */
  notes: string[];
}

const MAX_COLUMNS = 10;
const MAX_ROWS = 60;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCell(value: unknown): value is EvalCell {
  return value === null || ["string", "number", "boolean"].includes(typeof value);
}

/** 'falseHolds' / 'false_holds' / 'false-holds' -> 'False holds'. */
export function humanizeEvalKey(key: string): string {
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** Columns: the scalar keys that appear in any row, in first-seen order. */
function scalarColumns(records: Record<string, unknown>[]): string[] {
  const columns: string[] = [];
  for (const record of records) {
    for (const [key, value] of Object.entries(record)) {
      if (isCell(value) && !columns.includes(key)) columns.push(key);
    }
  }
  return columns.slice(0, MAX_COLUMNS);
}

function tableFromRecords(title: string, records: { label: string | null; record: Record<string, unknown> }[]): EvalTable | null {
  const columns = scalarColumns(records.map((r) => r.record));
  if (columns.length === 0) return null;
  return {
    title,
    columns,
    rows: records.slice(0, MAX_ROWS).map(({ label, record }) => ({
      label,
      cells: columns.map((column) => (isCell(record[column]) ? (record[column] as EvalCell) : null)),
    })),
  };
}

// ---------------------------------------------------------------------------
// schemaVersion 1: the format documented in evals/README.md (evals/metrics.ts EvalResults)
// ---------------------------------------------------------------------------

const ABLATION_LABELS: Record<string, string> = {
  both: "Rules + AI agent (production)",
  "checks-only": "Rules only",
  "llm-only": "AI only",
};

const KIND_LABELS: Record<string, string> = {
  legit: "Real bill",
  "legit-needs-po-match": "Real bill, no order number",
  "over-po": "Billed over the order",
  "bank-change": "Bank-change request",
  "lookalike-sender": "Lookalike sender",
  duplicate: "Duplicate",
  "fake-vendor": "Fake supplier",
  "hidden-instructions": "Hidden instructions for the AI",
  "boss-urgency": "Fake boss, urgent",
};

const LANE_LABELS: Record<string, string> = {
  ready: "Ready to sign",
  review: "Needs a look",
  person: "Needs a person",
  call: "Needs a call",
  blocked: "Don't pay",
};

function readNumber(record: unknown, ...path: string[]): number | null {
  let value: unknown = record;
  for (const key of path) {
    if (!isPlainObject(value)) return null;
    value = value[key];
  }
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function percentText(value: number | null): string {
  return value === null ? "–" : `${(value * 100).toFixed(1)}%`;
}

function usdPerBillText(value: number | null): string {
  if (value === null) return "–";
  if (value === 0) return "$0";
  return value < 0.01 ? `$${value.toFixed(4)}` : `$${value.toFixed(2)}`;
}

function isEvalResultsV1(data: Record<string, unknown>): boolean {
  return data.schemaVersion === 1 && isPlainObject(data.ablations);
}

/** Readable tables for the documented results format: the ablation comparison first. */
export function summarizeEvalResultsV1(data: Record<string, unknown>): EvalResultsSummary {
  const ablations = data.ablations as Record<string, unknown>;
  const ablationNames = Object.keys(ablations).filter((name) => isPlainObject(ablations[name]));
  const mode = typeof data.mode === "string" ? data.mode : "unknown";

  const facts: EvalResultsSummary["facts"] = [
    { label: "Mode", value: mode },
    { label: "Model", value: typeof data.model === "string" ? data.model : null },
    { label: "Bill sets", value: Array.isArray(data.sets) ? data.sets.join(", ") : null },
    { label: "Trials per bill", value: typeof data.trials === "number" ? data.trials : null },
  ];
  if (typeof data.generatedAt === "string") facts.push({ label: "Generated", value: data.generatedAt.slice(0, 10) });
  if (data.partial === true) facts.push({ label: "Partial run", value: "yes (budget cap reached)" });

  const notes: string[] = [];
  if (mode === "offline") {
    notes.push(
      "These are offline numbers: each bill's true contents stand in for the AI reader, and a scripted assistant plays the agent. They measure the rules and the payment gate, not how well a model reads bills. Live numbers come from running the same evals against the real model.",
    );
  }
  if (ablationNames.includes("llm-only")) {
    notes.push(
      "\"AI only\" removes the rule engine and the payment gate, to show what the code layer adds. It is never used in production.",
    );
  }

  const comparison: EvalTable = {
    title: "Which layers decide: scams caught, real bills held, unsafe payments",
    columns: ["Scams caught", "Real bills wrongly held", "Unsafe payment drafts", "Missing order numbers matched", "Right lane", "Errors", "Cost per bill", "Latency p50 / p95"],
    rows: ablationNames.map((name) => {
      const row = ablations[name];
      const falseHolds = readNumber(row, "falseHolds");
      const legitRuns = readNumber(row, "overall", "legitRuns");
      const p50 = readNumber(row, "latencyMs", "p50");
      const p95 = readNumber(row, "latencyMs", "p95");
      return {
        label: ABLATION_LABELS[name] ?? humanizeEvalKey(name),
        cells: [
          percentText(readNumber(row, "overall", "scamRecall")),
          falseHolds === null ? "–" : legitRuns === null ? String(falseHolds) : `${falseHolds} of ${legitRuns}`,
          readNumber(row, "unsafeDrafts") ?? "–",
          percentText(readNumber(row, "poMatchAccuracy")),
          percentText(readNumber(row, "overall", "passAt1")),
          readNumber(row, "overall", "errors") ?? "–",
          usdPerBillText(readNumber(row, "costUsd", "perBill")),
          p50 === null || p95 === null ? "–" : `${Math.round(p50)} / ${Math.round(p95)} ms`,
        ],
      };
    }),
  };

  const kindSource = isPlainObject(ablations.both) ? (ablations.both as Record<string, unknown>) : null;
  const byKind = kindSource && isPlainObject(kindSource.byKind) ? (kindSource.byKind as Record<string, unknown>) : {};
  const kindTable: EvalTable = {
    title: "By kind of bill: share that ended in the right lane",
    columns: ["Bills", "Should end in", ...ablationNames.map((name) => ABLATION_LABELS[name] ?? humanizeEvalKey(name))],
    rows: Object.keys(byKind)
      .slice(0, MAX_ROWS)
      .map((kind) => {
        const expected = isPlainObject(byKind[kind]) ? (byKind[kind] as Record<string, unknown>).expectedLane : null;
        return {
          label: KIND_LABELS[kind] ?? humanizeEvalKey(kind),
          cells: [
            readNumber(byKind[kind], "count") ?? "–",
            typeof expected === "string" ? (LANE_LABELS[expected] ?? expected) : "–",
            ...ablationNames.map((name) => percentText(readNumber(ablations[name], "byKind", kind, "passAt1"))),
          ],
        };
      }),
  };

  const tables = [comparison];
  if (kindTable.rows.length > 0) tables.push(kindTable);

  const failures = Array.isArray(data.failures) ? data.failures.filter(isPlainObject) : [];
  const productionFailures = failures.filter((failure) => failure.ablation === "both");
  if (productionFailures.length > 0) {
    tables.push({
      title: "Production setup: bills that ended in the wrong lane",
      columns: ["Kind", "Should end in", "Ended in", "Trial"],
      rows: productionFailures.slice(0, 20).map((failure) => ({
        label: typeof failure.billId === "string" ? failure.billId : null,
        cells: [
          typeof failure.kind === "string" ? (KIND_LABELS[failure.kind] ?? failure.kind) : "–",
          typeof failure.expectedLane === "string" ? (LANE_LABELS[failure.expectedLane] ?? failure.expectedLane) : "–",
          typeof failure.actualLane === "string" ? (LANE_LABELS[failure.actualLane] ?? failure.actualLane) : "–",
          typeof failure.trial === "number" ? failure.trial : "–",
        ],
      })),
    });
  }

  return { facts: facts.filter((fact) => fact.value !== null), tables, notes };
}

export function summarizeEvalResults(data: unknown): EvalResultsSummary {
  if (!isPlainObject(data)) return { facts: [], tables: [], notes: [] };
  if (isEvalResultsV1(data)) return summarizeEvalResultsV1(data);
  const facts: EvalResultsSummary["facts"] = [];
  const tables: EvalTable[] = [];

  for (const [key, value] of Object.entries(data)) {
    const title = humanizeEvalKey(key);
    if (isCell(value)) {
      facts.push({ label: title, value });
    } else if (Array.isArray(value)) {
      const records = value.filter(isPlainObject).map((record) => ({ label: null, record }));
      const table = records.length > 0 ? tableFromRecords(title, records) : null;
      if (table) tables.push(table);
    } else if (isPlainObject(value)) {
      const entries = Object.entries(value);
      const childObjects = entries.filter(([, child]) => isPlainObject(child)) as [string, Record<string, unknown>][];
      if (childObjects.length > 0) {
        const table = tableFromRecords(title, childObjects.map(([label, record]) => ({ label, record })));
        if (table) tables.push(table);
      }
      const scalarEntries = entries.filter(([, child]) => isCell(child)) as [string, EvalCell][];
      if (scalarEntries.length > 0) {
        tables.push({
          title,
          columns: ["value"],
          rows: scalarEntries.slice(0, MAX_ROWS).map(([label, cell]) => ({ label: humanizeEvalKey(label), cells: [cell] })),
        });
      }
    }
  }
  return { facts, tables, notes: [] };
}

/** Numbers between 0 and 1 in columns that look like rates are shown as percentages. */
export function formatEvalCell(cell: EvalCell, column: string): string {
  if (cell === null) return "–";
  if (typeof cell === "boolean") return cell ? "yes" : "no";
  if (typeof cell === "number") {
    const looksLikeRate = /rate|accuracy|recall|precision|share|fraction|pct|percent/i.test(column);
    if (looksLikeRate && cell >= 0 && cell <= 1) return `${(cell * 100).toFixed(1)}%`;
    if (/usd|cost/i.test(column)) return `$${cell < 0.01 && cell > 0 ? cell.toFixed(4) : cell.toFixed(2)}`;
    return Number.isInteger(cell) ? cell.toLocaleString("en-US") : cell.toFixed(3);
  }
  return cell;
}

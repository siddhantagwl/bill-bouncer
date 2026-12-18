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

export function summarizeEvalResults(data: unknown): EvalResultsSummary {
  if (!isPlainObject(data)) return { facts: [], tables: [] };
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
  return { facts, tables };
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

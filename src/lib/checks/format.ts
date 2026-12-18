/**
 * Plain-English formatting for check details. Check details go to the owner's card AND into the
 * acting agent's brief, so anything that came from the bill itself is reduced to a safe shape
 * (an id, a domain, a number) before it appears in a sentence.
 */

const ownerDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/** '2026-11-20' -> 'Nov 20, 2026'. */
export function formatOwnerDate(isoDate: string): string {
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return safeIdForDetail(isoDate);
  return ownerDate.format(new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))));
}

/** Days from `fromIsoDate` to `toIsoDate` (positive when `to` is later). Null if either is not a date. */
export function daysBetweenIsoDates(fromIsoDate: string, toIsoDate: string): number | null {
  const from = Date.parse(`${fromIsoDate.slice(0, 10)}T00:00:00Z`);
  const to = Date.parse(`${toIsoDate.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(from) || Number.isNaN(to)) return null;
  return Math.round((to - from) / 86_400_000);
}

/** 'once', 'twice', '14 times'. */
export function formatHowManyTimes(count: number): string {
  if (count === 1) return "once";
  if (count === 2) return "twice";
  return `${count} times`;
}

/** '8.1%' */
export function formatPercentOf(part: number, whole: number): string {
  if (whole === 0) return "100%";
  return `${((part / whole) * 100).toFixed(1).replace(/\.0$/, "")}%`;
}

/** '6' or '6.5' (no long float tails). */
export function formatPlainNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(3)));
}

const UNPLURALIZED_UNITS = new Set(["ea", "each", "gal", "ft", "lb", "lbs", "oz", "pcs", "pc", "qty", "box", "ct"]);

/** '6 cases', '72 ea', '1 case'. Units from a bill are reduced to letters first. */
export function formatQuantityWithUnit(quantity: number, unit: string): string {
  const cleanUnit = unit.replace(/[^A-Za-z]/g, "").slice(0, 12).toLowerCase() || "units";
  const plural = quantity !== 1 && !UNPLURALIZED_UNITS.has(cleanUnit) && !cleanUnit.endsWith("s") && cleanUnit.length > 2;
  return `${formatPlainNumber(quantity)} ${plural ? `${cleanUnit}s` : cleanUnit}`;
}

/** An id-shaped string from a bill or a model (invoice number, PO number, SKU): no spaces, no prose. */
export function safeIdForDetail(raw: string): string {
  return raw.replace(/[^A-Za-z0-9#._/-]/g, "").slice(0, 32) || "(unreadable)";
}

/** A domain from a bill: letters, digits, dots and hyphens only. */
export function safeDomainForDetail(domain: string): string {
  return domain.replace(/[^\p{L}\p{N}.-]/gu, "").slice(0, 80) || "(unreadable)";
}

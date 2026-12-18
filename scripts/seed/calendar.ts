/**
 * Pure date arithmetic on 'YYYY-MM-DD' strings (UTC, no clock reads), plus the business's
 * payment-run policy. Everything is relative to DEMO_TODAY = 2026-12-14 (a Monday).
 */

export const DEMO_TODAY = "2026-12-14";
/** The last Friday payment run before DEMO_TODAY. Paid past bills are paid on or before it. */
export const LAST_PAYMENT_RUN = "2026-12-11";
/** Past bills cover 12 months: paid on or after this date. */
export const HISTORY_START = "2025-12-15";

const MS_PER_DAY = 86_400_000;

export function isoToDayNumber(iso: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) throw new Error(`Not an ISO date: ${iso}`);
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / MS_PER_DAY;
}

export function dayNumberToIso(dayNumber: number): string {
  return new Date(dayNumber * MS_PER_DAY).toISOString().slice(0, 10);
}

export function addDays(iso: string, days: number): string {
  return dayNumberToIso(isoToDayNumber(iso) + days);
}

/** b - a in days. */
export function daysBetween(a: string, b: string): number {
  return isoToDayNumber(b) - isoToDayNumber(a);
}

/** 0 = Sunday ... 6 = Saturday. */
export function weekdayOf(iso: string): number {
  return new Date(isoToDayNumber(iso) * MS_PER_DAY).getUTCDay();
}

export function isWeekday(iso: string): boolean {
  const day = weekdayOf(iso);
  return day >= 1 && day <= 5;
}

export function nextBusinessDay(iso: string): string {
  let day = addDays(iso, 1);
  while (!isWeekday(day)) day = addDays(day, 1);
  return day;
}

export function lastFridayOnOrBefore(iso: string): string {
  const back = (weekdayOf(iso) - 5 + 7) % 7;
  return addDays(iso, -back);
}

export function firstFridayOnOrAfter(iso: string): string {
  const ahead = (5 - weekdayOf(iso) + 7) % 7;
  return addDays(iso, ahead);
}

/**
 * Teresa's policy: bills are paid in the Friday run on or just before the due date, but never
 * sooner than 3 days after the invoice date (it has to be received and checked first).
 */
export function paymentRunFor(invoiceDate: string, dueDate: string): string {
  const earliest = addDays(invoiceDate, 3);
  const beforeDue = lastFridayOnOrBefore(dueDate);
  return beforeDue >= earliest ? beforeDue : firstFridayOnOrAfter(earliest);
}

/** True when a bill with these dates would already have been paid by the last payment run. */
export function wouldBePaidByLastRun(invoiceDate: string, dueDate: string): boolean {
  return paymentRunFor(invoiceDate, dueDate) <= LAST_PAYMENT_RUN;
}

/** Every weekday in [from, to]. */
export function weekdaysBetween(from: string, to: string): string[] {
  const days: string[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) {
    if (isWeekday(day)) days.push(day);
  }
  return days;
}

/** 'YYYY-MM-DDTHH:MM:00.000Z' */
export function isoDateTime(date: string, hour: number, minute: number): string {
  const hh = String(hour).padStart(2, "0");
  const mm = String(minute).padStart(2, "0");
  return `${date}T${hh}:${mm}:00.000Z`;
}

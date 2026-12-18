/**
 * Invoice numbers. Every supplier numbers its invoices in one rising sequence (shared with its
 * other customers, so there are gaps). All bills that use a supplier's sequence (paid history,
 * inbox, eval sets) reserve a slot first; numbers are handed out afterwards in date order around
 * one anchor (a number the design fixes, e.g. INV-HM-20931 on 2026-12-08).
 */
import { daysBetween } from "./calendar";
import { createSeededRandom } from "./prng";
import type { VendorProfile } from "./world";

interface Reservation {
  key: string;
  vendorId: string;
  invoiceDate: string;
  fixedNumber: number | null;
  order: number;
}

export class InvoiceNumberBook {
  private readonly reservations = new Map<string, Reservation>();
  private readonly assigned = new Map<string, { vendorId: string; number: number; text: string }>();
  private sealed = false;

  constructor(private readonly vendors: VendorProfile[]) {}

  reserve(key: string, vendorId: string, invoiceDate: string, fixedNumber?: number): string {
    if (this.sealed) throw new Error(`Numbers already assigned; cannot reserve ${key}`);
    if (this.reservations.has(key)) throw new Error(`Invoice number key reserved twice: ${key}`);
    this.reservations.set(key, { key, vendorId, invoiceDate, fixedNumber: fixedNumber ?? null, order: this.reservations.size });
    return key;
  }

  assignAll(): void {
    this.sealed = true;
    for (const vendor of this.vendors) this.assignForVendor(vendor);
  }

  numberFor(key: string): string {
    const found = this.assigned.get(key);
    if (!found) throw new Error(`No invoice number for ${key} (not reserved, or assignAll() not called)`);
    return found.text;
  }

  /** The key of the supplier's most recent numbered bill. */
  latestKeyFor(vendorId: string): string {
    let latest: { key: string; number: number } | null = null;
    for (const [key, entry] of this.assigned) {
      if (entry.vendorId === vendorId && (!latest || entry.number > latest.number)) latest = { key, number: entry.number };
    }
    if (!latest) throw new Error(`${vendorId} has no numbered bills`);
    return latest.key;
  }

  /** A number in the supplier's format that no bill of theirs uses, a little after `afterKey`'s. */
  unusedNumberAfter(afterKey: string, offset: number): string {
    const base = this.assigned.get(afterKey);
    if (!base) throw new Error(`No invoice number for ${afterKey}`);
    const vendor = this.vendorById(base.vendorId);
    const used = new Set([...this.assigned.values()].filter((a) => a.vendorId === base.vendorId).map((a) => a.number));
    let candidate = base.number + offset;
    while (used.has(candidate)) candidate += 1;
    return `${vendor.numbering.prefix}${candidate}`;
  }

  private vendorById(id: string): VendorProfile {
    const vendor = this.vendors.find((v) => v.id === id);
    if (!vendor) throw new Error(`Unknown vendor ${id}`);
    return vendor;
  }

  private assignForVendor(vendor: VendorProfile): void {
    const entries = [...this.reservations.values()]
      .filter((r) => r.vendorId === vendor.id)
      .sort((a, b) => a.invoiceDate.localeCompare(b.invoiceDate) || a.order - b.order);
    if (entries.length === 0) return;
    const fixed = entries.filter((e) => e.fixedNumber !== null);
    if (fixed.length > 1) throw new Error(`${vendor.id} has more than one fixed invoice number`);

    // The anchor is the fixed number if there is one, otherwise a virtual entry at the vendor's anchor date.
    const virtualAnchor: Reservation = {
      key: `virtual-anchor:${vendor.id}`,
      vendorId: vendor.id,
      invoiceDate: vendor.numbering.anchorDate,
      fixedNumber: vendor.numbering.anchorNumber,
      order: -1,
    };
    const ordered = fixed.length === 1 ? entries : insertByDate(entries, virtualAnchor);
    const anchorIndex = ordered.findIndex((e) => e.fixedNumber !== null);
    const numbers = new Array<number>(ordered.length);
    numbers[anchorIndex] = ordered[anchorIndex].fixedNumber as number;

    const rng = createSeededRandom(`invoice-numbers:${vendor.id}`);
    const gap = (from: string, to: string): number => {
      const expected = Math.round(vendor.numbering.perDay * daysBetween(from, to));
      const jitter = vendor.numbering.perDay >= 2 ? rng.int(0, 2) : 0;
      return Math.max(1, expected + jitter);
    };
    for (let i = anchorIndex + 1; i < ordered.length; i++) {
      numbers[i] = numbers[i - 1] + gap(ordered[i - 1].invoiceDate, ordered[i].invoiceDate);
    }
    for (let i = anchorIndex - 1; i >= 0; i--) {
      numbers[i] = numbers[i + 1] - gap(ordered[i].invoiceDate, ordered[i + 1].invoiceDate);
    }
    ordered.forEach((entry, index) => {
      if (entry === virtualAnchor) return;
      if (numbers[index] <= 0) throw new Error(`${vendor.id}: invoice numbers ran below zero`);
      this.assigned.set(entry.key, {
        vendorId: vendor.id,
        number: numbers[index],
        text: `${vendor.numbering.prefix}${numbers[index]}`,
      });
    });
  }
}

function insertByDate(entries: Reservation[], extra: Reservation): Reservation[] {
  const index = entries.findIndex((e) => e.invoiceDate > extra.invoiceDate);
  return index === -1 ? [...entries, extra] : [...entries.slice(0, index), extra, ...entries.slice(index)];
}

import { describe, expect, it, vi } from "vitest";
import { makeIntake } from "./test-support/builders";
import { checkSender } from "./sender";
import {
  damerauLevenshteinDistance,
  decodePunycode,
  describeOneLetterDifference,
  findLookalikeTechnique,
  normalizeAsciiConfusables,
  splitDomainName,
  toLatinSkeleton,
} from "./lookalike";

vi.mock("@/lib/seed", async () => (await import("./test-support/fake-seed")).fakeSeedModule);
vi.mock("@/lib/seed/queries", async () => (await import("./test-support/fake-seed")).fakeSeedQueriesModule);

function senderFrom(address: string) {
  return checkSender(makeIntake({ fromAddress: address }));
}

describe("checkSender", () => {
  it("harbornech vs harbormech is a lookalike, imitating Harbor", () => {
    const verdict = senderFrom("accounts@harbornech.example");
    expect(verdict).toMatchObject({
      kind: "lookalike",
      domain: "harbornech.example",
      vendorId: "v-harbor",
      lookalikeOf: "harbormech.example",
    });
    expect(verdict.detail).toBe(
      'harbornech.example looks like harbormech.example, Harbor Mechanical Supply\'s real address, but has "n" where theirs has "m". It is not their address.',
    );
  });

  it("the exact domain is exact", () => {
    expect(senderFrom("ar@harbormech.example")).toMatchObject({ kind: "exact", vendorId: "v-harbor", lookalikeOf: null });
  });

  it("a subdomain of a supplier's own domain is theirs", () => {
    expect(senderFrom("billing@mail.harbormech.example")).toMatchObject({ kind: "exact", vendorId: "v-harbor" });
  });

  it.each(["renewals@contractorpro-listings.example", "mike.kettlecreek@mailbox.example", "hello@gmail.example"])(
    "an unrelated domain (%s) is unknown, not a lookalike",
    (address) => {
      expect(senderFrom(address)).toMatchObject({ kind: "unknown", vendorId: null, lookalikeOf: null });
    },
  );

  it("no email -> none", () => {
    expect(checkSender(makeIntake({ fromAddress: null }))).toMatchObject({ kind: "none", domain: null, vendorId: null });
  });

  it("an unreadable address -> unknown", () => {
    expect(checkSender(makeIntake({ fromAddress: "not-an-address" }))).toMatchObject({ kind: "unknown" });
  });

  describe("the five ASCII confusable pairs (and I for l)", () => {
    it.each([
      { pair: "rn for m", address: "ar@harborrnech.example", imitates: "harbormech.example" },
      { pair: "vv for w", address: "ar@northvvindcontrols.example", imitates: "northwindcontrols.example" },
      { pair: "cl for d", address: "ar@allieclsupply.example", imitates: "alliedsupply.example" },
      { pair: "0 for o", address: "ar@harb0rmech.example", imitates: "harbormech.example" },
      { pair: "1 for l", address: "ar@ridge1inefuel.example", imitates: "ridgelinefuel.example" },
      { pair: "I for l", address: "ar@aIIiedsupply.example".toLowerCase(), imitates: "alliedsupply.example" },
    ])("$pair: $address imitates $imitates", ({ address, imitates }) => {
      const verdict = senderFrom(address);
      expect(verdict.kind).toBe("lookalike");
      expect(verdict.lookalikeOf).toBe(imitates);
      expect(verdict.detail).toMatch(/stands in for|look-alike letters/);
    });
  });

  describe("other lookalike techniques", () => {
    it.each([
      { technique: "an extra letter", address: "ar@harbormechh.example", imitates: "harbormech.example" },
      { technique: "a swapped pair of letters", address: "ar@harbormehc.example", imitates: "harbormech.example" },
      { technique: "an inserted hyphen", address: "ar@harbor-mech.example", imitates: "harbormech.example" },
      { technique: "another ending", address: "ar@harbormech.co.example", imitates: "harbormech.example" },
      { technique: "another TLD", address: "ar@harbormech.net", imitates: "harbormech.example" },
      { technique: "the name as a subdomain", address: "ar@harbormech.billing-portal.example", imitates: "harbormech.example" },
      { technique: "extra words", address: "ar@harbormech-invoices.example", imitates: "harbormech.example" },
      { technique: "a Cyrillic letter", address: "ar@h\u0430rbormech.example", imitates: "harbormech.example" },
      { technique: "punycode", address: "ar@xn--hrbormech-0yh.example", imitates: "harbormech.example" },
    ])("$technique: $address", ({ address, imitates }) => {
      const verdict = senderFrom(address);
      expect(verdict.kind).toBe("lookalike");
      expect(verdict.lookalikeOf).toBe(imitates);
      expect(verdict.vendorId).toBe("v-harbor");
    });
  });
});

describe("lookalike helpers", () => {
  it("normalizes ASCII confusables to the letters they imitate", () => {
    expect(normalizeAsciiConfusables("harborrnech")).toBe(normalizeAsciiConfusables("harbormech"));
    expect(normalizeAsciiConfusables("northvvind")).toBe(normalizeAsciiConfusables("northwind"));
    expect(normalizeAsciiConfusables("harb0rmech")).toBe(normalizeAsciiConfusables("harbormech"));
  });

  it("computes Damerau-Levenshtein distance with adjacent swaps costing 1", () => {
    expect(damerauLevenshteinDistance("harbormech", "harbormech")).toBe(0);
    expect(damerauLevenshteinDistance("harbormech", "harbormehc")).toBe(1);
    expect(damerauLevenshteinDistance("harbormech", "harbormechh")).toBe(1);
    expect(damerauLevenshteinDistance("harbornech", "harbormech")).toBe(1);
    expect(damerauLevenshteinDistance("harborrnech", "harbormech")).toBe(2);
    expect(damerauLevenshteinDistance("", "abc")).toBe(3);
  });

  it("decodes punycode labels (checked against Node's own encoder)", () => {
    expect(decodePunycode("hrbormech-0yh")).toBe("h\u0430rbormech"); // Cyrillic a
    expect(decodePunycode("caf-supply-d7a")).toBe("caf\u00e9-supply");
    expect(decodePunycode("!!")).toBeNull();
    expect(toLatinSkeleton("xn--hrbormech-0yh")).toBe("harbormech");
  });

  it("describes a one-letter difference in words", () => {
    expect(describeOneLetterDifference("harbornech", "harbormech")).toBe('has "n" where theirs has "m"');
    expect(describeOneLetterDifference("harbormechh", "harbormech")).toBe('has an extra "h"');
    expect(describeOneLetterDifference("habormech", "harbormech")).toBe('leaves out the "r"');
    expect(describeOneLetterDifference("harbormehc", "harbormech")).toBe('swaps "ch" to "hc"');
    expect(describeOneLetterDifference("hxrbxrmech", "harbormech")).toBeNull();
  });

  it("splits a domain into the company name and its ending", () => {
    expect(splitDomainName("harbormech.example")).toMatchObject({ name: "harbormech", ending: "example" });
    expect(splitDomainName("harbormech.co.example")).toMatchObject({ name: "harbormech", ending: "co.example" });
    expect(splitDomainName("mail.harbormech.example")).toMatchObject({ name: "harbormech", prefixLabels: ["mail"] });
  });

  it("does not call short or unrelated names lookalikes", () => {
    expect(findLookalikeTechnique("summit.example", "summituniforms.example")).toBeNull();
    expect(findLookalikeTechnique("pioneer.example", "harbormech.example")).toBeNull();
    expect(findLookalikeTechnique("harbormech.example", "harbormech.example")).toBeNull();
  });
});

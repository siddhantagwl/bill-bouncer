import { describe, expect, it } from "vitest";
import { collectUniqueLinks, findUrlsInText } from "./links";
import { findMoneyAmountsCents } from "./money";
import { parseEmailSender } from "./sender";
import { capTextWithEllipsis, countInvisibleChars, normalizeTextLayout, stripInvisibleChars } from "./text";

describe("findMoneyAmountsCents", () => {
  it("reads $-style amounts as cents, each once, in order", () => {
    expect(findMoneyAmountsCents("Total $8,412.00 (was $ 386.40); fee $689; due $8,412.00 again")).toEqual([841_200, 38_640, 68_900]);
  });

  it("reads USD amounts and amounts printed with cents but no sign", () => {
    expect(findMoneyAmountsCents("USD 1,224.00 | Amount due: 2,980.00 | 17.50 per unit")).toEqual([122_400, 298_000, 1_750]);
  });

  it("ignores dates, versions, phone numbers and plain counts", () => {
    expect(findMoneyAmountsCents("Dated 12.14.2026, form v1.17.1, call 555-0142, 72 ea")).toEqual([]);
  });
});

describe("findUrlsInText / collectUniqueLinks", () => {
  it("finds web addresses and trims sentence punctuation", () => {
    expect(findUrlsInText("Pay at https://pay.example/renew. Or (see www.contractorpro-listings.example/faq), thanks!")).toEqual([
      "https://pay.example/renew",
      "www.contractorpro-listings.example/faq",
    ]);
  });

  it("de-duplicates and caps", () => {
    const many = Array.from({ length: 80 }, (_, i) => `https://x${i}.example`);
    expect(collectUniqueLinks(["https://a.example", " https://a.example ", ...many])).toHaveLength(50);
  });
});

describe("parseEmailSender", () => {
  it("lowercases the domain and keeps the display name", () => {
    expect(parseEmailSender({ fromAddress: "AR@HarborMech.Example", fromName: " Harbor   Mechanical ", subject: "", html: null, text: null })).toEqual({
      address: "AR@harbormech.example",
      domain: "harbormech.example",
      displayName: "Harbor Mechanical",
    });
  });

  it("accepts 'Name <address>' and returns null without an email", () => {
    expect(parseEmailSender({ fromAddress: "Accounts <accounts@harbornech.example>", fromName: "", subject: "", html: null, text: null })?.domain).toBe(
      "harbornech.example",
    );
    expect(parseEmailSender(null)).toBeNull();
  });

  it("keeps an unreadable address with an empty domain", () => {
    expect(parseEmailSender({ fromAddress: "nobody", fromName: "", subject: "", html: null, text: null })?.domain).toBe("");
  });
});

describe("text helpers", () => {
  it("counts and strips zero-width characters (U+200B-U+200D, U+2060, U+FEFF) and invisible tags", () => {
    const text = "a\u200Bb\u200Cc\u200Dd\u2060e\uFEFFf\u{E0041}";
    expect(countInvisibleChars(text)).toBe(6);
    expect(stripInvisibleChars(text)).toBe("abcdef");
  });

  it("keeps line structure while collapsing spaces", () => {
    expect(normalizeTextLayout("  a   b \n\n\n\n c\t\td  ")).toBe("a b\n\nc d");
  });

  it("caps text with an ellipsis", () => {
    expect(capTextWithEllipsis("abcdef", 4)).toBe("abc\u2026");
    expect(capTextWithEllipsis("abc", 4)).toBe("abc");
  });
});

import { describe, expect, it } from "vitest";
import type { IncomingBill } from "@/lib/domain/types";
import { emailDocumentForBill, escapeHtml } from "./email-document";

function billWithEmail(email: IncomingBill["email"]): IncomingBill {
  return { id: "cb-1", source: "custom-form", receivedAt: "2026-12-14T09:00:00.000Z", email, attachment: null };
}

describe("emailDocumentForBill", () => {
  it("escapes plain-text emails", () => {
    const doc = emailDocumentForBill(
      billWithEmail({ fromAddress: "a@b.example", fromName: "A", subject: "S", html: null, text: "<script>alert(1)</script>" }),
    );
    expect(doc).not.toContain("<script>");
    expect(doc).toContain("&lt;script&gt;");
  });

  it("explains PDF-only and missing bills", () => {
    expect(emailDocumentForBill(billWithEmail(null))).toContain("without an email");
    expect(emailDocumentForBill(null)).toContain("couldn&#39;t find");
  });

  it("serves our own template HTML as is", () => {
    const html = "<!DOCTYPE html><p>Hello</p>";
    expect(emailDocumentForBill(billWithEmail({ fromAddress: "a@b.example", fromName: "A", subject: "S", html, text: null }))).toBe(html);
  });
});

describe("escapeHtml", () => {
  it("escapes all five special characters", () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
  });
});

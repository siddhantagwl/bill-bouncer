/**
 * The security headers next.config.ts adds to every app page (WEBSEC-7), matched with Next's own
 * path matcher for `source` patterns. The email and PDF routes keep their own, stricter headers.
 */
import { describe, expect, it } from "vitest";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import nextConfig from "../../next.config";

async function headersFor(path: string): Promise<Record<string, string>> {
  const rules = (await nextConfig.headers?.()) ?? [];
  const found: Record<string, string> = {};
  for (const rule of rules) {
    if (getPathMatch(rule.source, { strict: true, removeUnnamedParams: true })(path) === false) continue;
    for (const header of rule.headers) found[header.key.toLowerCase()] = header.value;
  }
  return found;
}

describe("security headers on app pages (WEBSEC-7)", () => {
  it.each(["/", "/sign", "/activity", "/how-it-works", "/api/session"])("%s can't be framed, has a CSP, nosniff and a referrer policy", async (path) => {
    const headers = await headersFor(path);
    expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(headers["content-security-policy"]).toContain("object-src 'self'");
    expect(headers["content-security-policy"]).toContain("frame-src 'self'");
    expect(headers["content-security-policy"]).toContain("base-uri 'self'");
    expect(headers["content-security-policy"]).toMatch(/script-src 'self'/);
    expect(headers["x-frame-options"]).toBe("DENY");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
  });

  it.each(["/api/bills/bill-01/email", "/api/bills/cb-1234/pdf"])("leaves %s to its own stricter headers (it's shown inside our own pages)", async (path) => {
    const headers = await headersFor(path);
    expect(headers["content-security-policy"]).toBeUndefined();
    expect(headers["x-frame-options"]).toBeUndefined();
  });
});

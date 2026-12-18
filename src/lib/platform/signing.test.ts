import { describe, expect, it } from "vitest";
import type { PaymentDraft } from "@/lib/domain/types";
import { getConfig } from "./config";
import {
  canonicalDraftPayload,
  computeDraftToken,
  computeSessionCookieValue,
  type DraftBinding,
  readSessionCookieValue,
  signDraft,
  signSessionCookie,
  verifyDraft,
  verifyDraftToken,
  verifySessionCookie,
} from "./signing";
import { makeDraft } from "./test-fixtures";

const SESSION_ID = "0f1e2d3c4b5a69788796a5b4c3d2e1f0";
const SECRET = "x".repeat(32);

const binding: DraftBinding = {
  id: "draft-bill-01",
  billId: "bill-01",
  vendorId: "v-harbor",
  amountCents: 841_200,
  accountFingerprint: "0123456789abcdef",
};

/** Changes one character so the result has the same length but different content. */
function flipLastCharacter(value: string): string {
  const last = value.at(-1);
  return value.slice(0, -1) + (last === "A" ? "B" : "A");
}

describe("draft tokens", () => {
  it("round-trips with the configured SIGNING_SECRET", () => {
    const token = signDraft(SESSION_ID, binding);
    expect(verifyDraft(SESSION_ID, binding, token)).toBe(true);
    expect(token).toBe(computeDraftToken(getConfig().signingSecret, SESSION_ID, binding));
  });

  it("only covers the bound fields (a full draft signs the same as its binding)", () => {
    const draft: PaymentDraft = { ...makeDraft("bill-01"), ...binding };
    const relabeled: PaymentDraft = { ...draft, vendorName: "Someone Else", status: "scheduled" };
    expect(signDraft(SESSION_ID, draft)).toBe(signDraft(SESSION_ID, binding));
    expect(verifyDraft(SESSION_ID, relabeled, signDraft(SESSION_ID, binding))).toBe(true);
  });

  it.each([
    ["id", { id: "draft-bill-02" }],
    ["billId", { billId: "bill-06" }],
    ["vendorId", { vendorId: "v-pioneer" }],
    ["amountCents", { amountCents: 841_201 }],
    ["accountFingerprint", { accountFingerprint: "fedcba9876543210" }],
  ] as const)("fails when %s is tampered with", (_field, change) => {
    const token = signDraft(SESSION_ID, binding);
    expect(verifyDraft(SESSION_ID, { ...binding, ...change }, token)).toBe(false);
  });

  it("fails for another session", () => {
    const token = signDraft(SESSION_ID, binding);
    expect(verifyDraft("another-session", binding, token)).toBe(false);
  });

  it("fails for a tampered, truncated, empty or non-string token", () => {
    const token = signDraft(SESSION_ID, binding);
    expect(verifyDraft(SESSION_ID, binding, flipLastCharacter(token))).toBe(false);
    expect(verifyDraft(SESSION_ID, binding, token.slice(0, -1))).toBe(false);
    expect(verifyDraft(SESSION_ID, binding, `${token}A`)).toBe(false);
    expect(verifyDraft(SESSION_ID, binding, "")).toBe(false);
    expect(verifyDraft(SESSION_ID, binding, undefined as unknown as string)).toBe(false);
  });

  it("fails under a different secret", () => {
    const token = computeDraftToken(SECRET, SESSION_ID, binding);
    expect(verifyDraftToken(SECRET, SESSION_ID, binding, token)).toBe(true);
    expect(verifyDraftToken("y".repeat(32), SESSION_ID, binding, token)).toBe(false);
  });

  it("signs a versioned payload with a fixed field order", () => {
    expect(canonicalDraftPayload(SESSION_ID, binding)).toBe(
      JSON.stringify(["bb-draft-v1", SESSION_ID, "draft-bill-01", "bill-01", "v-harbor", 841_200, "0123456789abcdef"]),
    );
  });

  it("keeps field boundaries unambiguous", () => {
    const a = computeDraftToken(SECRET, SESSION_ID, { ...binding, billId: "bill|v", vendorId: "x" });
    const b = computeDraftToken(SECRET, SESSION_ID, { ...binding, billId: "bill", vendorId: "v|x" });
    expect(a).not.toBe(b);
  });

  it("refuses to sign an amount that isn't whole cents, and never verifies one", () => {
    expect(() => signDraft(SESSION_ID, { ...binding, amountCents: 8412.5 })).toThrow(/whole number of cents/);
    expect(() => signDraft("", binding)).toThrow(/session id is missing/);
    const token = signDraft(SESSION_ID, binding);
    expect(verifyDraft(SESSION_ID, { ...binding, amountCents: "841200" as unknown as number }, token)).toBe(false);
  });
});

describe("session cookie", () => {
  it("round-trips with the configured SESSION_SECRET", () => {
    const value = signSessionCookie(SESSION_ID);
    expect(value.startsWith(`${SESSION_ID}.`)).toBe(true);
    expect(verifySessionCookie(value)).toBe(SESSION_ID);
  });

  it("rejects a tampered id or signature", () => {
    const value = computeSessionCookieValue(SECRET, SESSION_ID);
    const [, signature] = value.split(".");
    expect(readSessionCookieValue(SECRET, value)).toBe(SESSION_ID);
    expect(readSessionCookieValue(SECRET, `${flipLastCharacter(SESSION_ID)}.${signature}`)).toBeNull();
    expect(readSessionCookieValue(SECRET, `${SESSION_ID}.${flipLastCharacter(signature)}`)).toBeNull();
    expect(readSessionCookieValue("y".repeat(32), value)).toBeNull();
  });

  it("rejects malformed values", () => {
    expect(verifySessionCookie("")).toBeNull();
    expect(verifySessionCookie(SESSION_ID)).toBeNull();
    expect(verifySessionCookie(`${SESSION_ID}.`)).toBeNull();
    expect(verifySessionCookie(`${signSessionCookie(SESSION_ID)}.extra`)).toBeNull();
    expect(verifySessionCookie(`a:b.${"x".repeat(43)}`)).toBeNull();
    expect(verifySessionCookie(`${"a".repeat(300)}.sig`)).toBeNull();
  });

  it("can't be forged from a draft token or the other secret", () => {
    const draftKeyCookie = computeSessionCookieValue(getConfig().signingSecret, SESSION_ID);
    expect(verifySessionCookie(draftKeyCookie)).toBeNull();
    expect(verifySessionCookie(`${SESSION_ID}.${signDraft(SESSION_ID, binding)}`)).toBeNull();
  });

  it("refuses to sign an id that isn't cookie- and key-safe", () => {
    expect(() => signSessionCookie("a.b")).toThrow(/session id must be/);
    expect(() => signSessionCookie("")).toThrow(/session id must be/);
  });
});

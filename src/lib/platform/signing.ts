/**
 * HMAC helpers. OWNER: platform module.
 *
 * A payment card's token binds the owner's tap to exactly what the card showed:
 * (sessionId, draft id, bill id, vendor id, amount in cents, account fingerprint).
 *
 * Both tokens are HMAC-SHA256 over a canonical payload: a JSON array with a version prefix and a
 * fixed field order. JSON keeps the fields unambiguous even if a value contains a separator.
 * Drafts are signed with SIGNING_SECRET, the session cookie with SESSION_SECRET, and the two
 * payloads carry different prefixes, so one kind of token can never stand in for the other.
 *
 * Server-only (node:crypto).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { PaymentDraft } from "@/lib/domain/types";
import { getConfig } from "./config";

export type DraftBinding = Pick<PaymentDraft, "id" | "billId" | "vendorId" | "amountCents" | "accountFingerprint">;

export const DRAFT_TOKEN_VERSION = "bb-draft-v1";
export const SESSION_COOKIE_VERSION = "bb-session-v1";

/** Session ids are short opaque strings; this keeps them safe inside cookies and store keys. */
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
/** A cookie longer than this can't be one we issued. */
const MAX_SESSION_COOKIE_LENGTH = 256;

export function isWellFormedSessionId(id: string): boolean {
  return SESSION_ID_PATTERN.test(id);
}

/** The exact string a draft token signs. Field order is part of the format: never reorder it. */
export function canonicalDraftPayload(sessionId: string, d: DraftBinding): string {
  return JSON.stringify([
    DRAFT_TOKEN_VERSION,
    sessionId,
    d.id,
    d.billId,
    d.vendorId,
    d.amountCents,
    d.accountFingerprint,
  ]);
}

function canonicalSessionCookiePayload(sessionId: string): string {
  return JSON.stringify([SESSION_COOKIE_VERSION, sessionId]);
}

function hmacSha256Base64Url(secret: string, payload: string): string {
  return createHmac("sha256", secret).update(payload, "utf8").digest("base64url");
}

/** Constant-time string comparison; strings of different lengths are simply unequal. */
function timingSafeEqualStrings(a: string, b: string): boolean {
  const aBytes = Buffer.from(a, "utf8");
  const bBytes = Buffer.from(b, "utf8");
  if (aBytes.length !== bBytes.length) return false;
  return timingSafeEqual(aBytes, bBytes);
}

function describeDraftBindingProblem(sessionId: unknown, d: DraftBinding): string | null {
  if (typeof sessionId !== "string" || sessionId === "") return "the session id is missing";
  const textFields = { id: d.id, billId: d.billId, vendorId: d.vendorId, accountFingerprint: d.accountFingerprint };
  for (const [field, value] of Object.entries(textFields)) {
    if (typeof value !== "string" || value === "") return `${field} is missing`;
  }
  if (!Number.isSafeInteger(d.amountCents)) return "amountCents must be a whole number of cents";
  return null;
}

/** Token for a draft, signed with an explicit secret. `signDraft()` uses SIGNING_SECRET. */
export function computeDraftToken(secret: string, sessionId: string, d: DraftBinding): string {
  const problem = describeDraftBindingProblem(sessionId, d);
  if (problem) throw new Error(`Can't sign payment draft: ${problem}.`);
  return hmacSha256Base64Url(secret, canonicalDraftPayload(sessionId, d));
}

/** Verifies a draft token against an explicit secret. Never throws on bad input. */
export function verifyDraftToken(secret: string, sessionId: string, d: DraftBinding, token: string): boolean {
  if (typeof token !== "string" || token === "") return false;
  if (describeDraftBindingProblem(sessionId, d) !== null) return false;
  return timingSafeEqualStrings(token, hmacSha256Base64Url(secret, canonicalDraftPayload(sessionId, d)));
}

export function signDraft(sessionId: string, d: DraftBinding): string {
  return computeDraftToken(getConfig().signingSecret, sessionId, d);
}

/** Timing-safe comparison. */
export function verifyDraft(sessionId: string, d: DraftBinding, token: string): boolean {
  return verifyDraftToken(getConfig().signingSecret, sessionId, d, token);
}

/** 'id.signature' with an explicit secret. `signSessionCookie()` uses SESSION_SECRET. */
export function computeSessionCookieValue(secret: string, id: string): string {
  if (!isWellFormedSessionId(id)) {
    throw new Error("Can't sign session cookie: the session id must be 1-128 letters, digits, '-' or '_'.");
  }
  return `${id}.${hmacSha256Base64Url(secret, canonicalSessionCookiePayload(id))}`;
}

/** Returns the session id if the cookie value is authentic for this secret, else null. */
export function readSessionCookieValue(secret: string, value: string): string | null {
  if (typeof value !== "string" || value.length > MAX_SESSION_COOKIE_LENGTH) return null;
  const parts = value.split(".");
  if (parts.length !== 2) return null;
  const [id, signature] = parts;
  if (!isWellFormedSessionId(id) || signature === "") return null;
  const expected = hmacSha256Base64Url(secret, canonicalSessionCookiePayload(id));
  return timingSafeEqualStrings(signature, expected) ? id : null;
}

/** 'id.signature' for the session cookie. */
export function signSessionCookie(id: string): string {
  return computeSessionCookieValue(getConfig().sessionSecret, id);
}

/** Returns the session id if the cookie value is authentic, else null. */
export function verifySessionCookie(value: string): string | null {
  return readSessionCookieValue(getConfig().sessionSecret, value);
}

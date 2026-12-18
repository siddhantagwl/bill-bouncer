/**
 * Session pruning, loading and cookie attributes. The next/headers cookie calls themselves
 * (getSessionId/resetSessionId) need a Next request scope and are not exercised here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionState } from "@/lib/domain/types";
import { resetConfigCache } from "./config";
import {
  createSessionId,
  findExpiredVisitorBillIds,
  loadSession,
  pruneExpiredVisitorBills,
  SESSION_COOKIE_NAME,
  sessionCookieOptions,
} from "./session";
import { signSessionCookie, verifySessionCookie } from "./signing";
import { emptySession, getStore, resetStoreForTests, VISITOR_BILL_TTL_SEC } from "./store";
import { makeAuditEvent, makeBillRun, makeCustomBillRef, makeDraft, makeVisitorBill } from "./test-fixtures";

const NOW = new Date("2026-12-14T12:00:00.000Z");
const TWO_HOURS_AGO = "2026-12-14T10:00:00.000Z";
const EXACTLY_ONE_HOUR_AGO = "2026-12-14T11:00:00.000Z";
const JUST_UNDER_ONE_HOUR_AGO = "2026-12-14T11:00:00.001Z";

function sessionWithVisitorBills(): SessionState {
  return {
    ...emptySession("s-prune", "2026-12-14T09:00:00.000Z"),
    customBills: [
      makeCustomBillRef("cb-old", TWO_HOURS_AGO),
      makeCustomBillRef("cb-hour", EXACTLY_ONE_HOUR_AGO),
      makeCustomBillRef("cb-fresh", JUST_UNDER_ONE_HOUR_AGO),
    ],
    runs: {
      "cb-old": makeBillRun("cb-old"),
      "cb-hour": makeBillRun("cb-hour"),
      "cb-fresh": makeBillRun("cb-fresh"),
      "bill-01": makeBillRun("bill-01"),
    },
    drafts: [
      makeDraft("cb-old"),
      { ...makeDraft("cb-hour"), id: "draft-scheduled", status: "scheduled" },
      makeDraft("cb-fresh"),
      makeDraft("bill-01"),
    ],
    calls: [{ billId: "cb-old", phone: null, transcript: "No supplier on file.", verdict: "not-on-file", at: TWO_HOURS_AGO }],
    audit: [makeAuditEvent("earlier")],
  };
}

describe("pruneExpiredVisitorBills", () => {
  it("removes visitor bills at least an hour old with their runs and unsigned drafts", () => {
    const { state, removedBillIds } = pruneExpiredVisitorBills(sessionWithVisitorBills(), NOW);

    expect(removedBillIds.sort()).toEqual(["cb-hour", "cb-old"]);
    expect(state.customBills.map((ref) => ref.id)).toEqual(["cb-fresh"]);
    expect(Object.keys(state.runs).sort()).toEqual(["bill-01", "cb-fresh"]);
    expect(state.drafts.map((d) => d.id)).toEqual(["draft-scheduled", "draft-cb-fresh", "draft-bill-01"]);
    expect(state.calls).toHaveLength(1);
    expect(state.audit.map((e) => e.action)).toEqual(["earlier", "visitor-bill-expired", "visitor-bill-expired"]);
    expect(state.audit.at(-1)).toMatchObject({ actor: "system", at: NOW.toISOString() });
  });

  it("returns the same state when nothing has expired", () => {
    const fresh: SessionState = {
      ...emptySession("s-fresh", "2026-12-14T09:00:00.000Z"),
      customBills: [makeCustomBillRef("cb-fresh", JUST_UNDER_ONE_HOUR_AGO)],
    };
    const result = pruneExpiredVisitorBills(fresh, NOW);
    expect(result.state).toBe(fresh);
    expect(result.removedBillIds).toEqual([]);
  });

  it("treats an unreadable creation time as expired", () => {
    const state: SessionState = {
      ...emptySession("s-odd", "2026-12-14T09:00:00.000Z"),
      customBills: [makeCustomBillRef("cb-odd", "not a date")],
    };
    expect(findExpiredVisitorBillIds(state, NOW)).toEqual(["cb-odd"]);
  });

  it("also drops runs stored under another key for an expired bill", () => {
    const state: SessionState = {
      ...emptySession("s-runs", "2026-12-14T09:00:00.000Z"),
      customBills: [makeCustomBillRef("cb-old", TWO_HOURS_AGO)],
      runs: { "run-123": makeBillRun("cb-old") },
    };
    expect(pruneExpiredVisitorBills(state, NOW).state.runs).toEqual({});
  });
});

describe("loadSession", () => {
  beforeEach(() => {
    resetStoreForTests();
  });

  afterEach(() => {
    resetStoreForTests();
  });

  it("gives a fresh empty session for a missing one WITHOUT saving it, so cookieless requests can't fill the store (WEBSEC-5)", async () => {
    const session = await loadSession("s-load-new");
    expect(session.id).toBe("s-load-new");
    expect(session.customBills).toEqual([]);
    expect(await getStore().getSession("s-load-new")).toBeNull();
    // The first real change saves it.
    await getStore().updateSession("s-load-new", (s) => {
      s.audit.push({ at: s.createdAt, billId: null, actor: "owner", action: "first-change", detail: "First change." });
    });
    expect((await getStore().getSession("s-load-new"))?.audit.map((event) => event.action)).toEqual(["first-change"]);
  });

  it("returns an existing session without rewriting it when nothing expired", async () => {
    const store = getStore();
    const saved = await store.updateSession("s-load-keep", (s) => {
      s.customBills.push(makeCustomBillRef("cb-new", new Date().toISOString()));
    });
    const loaded = await loadSession("s-load-keep");
    expect(loaded).toEqual(saved);
  });

  it("prunes expired visitor bills and deletes their stored copies", async () => {
    const store = getStore();
    const oldCreatedAt = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const freshCreatedAt = new Date().toISOString();
    await store.putCustomBill("s-load-prune", makeVisitorBill("cb-old"), VISITOR_BILL_TTL_SEC);
    await store.putCustomBill("s-load-prune", makeVisitorBill("cb-fresh"), VISITOR_BILL_TTL_SEC);
    await store.updateSession("s-load-prune", (s) => {
      s.customBills.push(makeCustomBillRef("cb-old", oldCreatedAt), makeCustomBillRef("cb-fresh", freshCreatedAt));
      s.runs["cb-old"] = makeBillRun("cb-old");
      s.drafts.push(makeDraft("cb-old"));
    });

    const loaded = await loadSession("s-load-prune");

    expect(loaded.customBills.map((ref) => ref.id)).toEqual(["cb-fresh"]);
    expect(loaded.runs).toEqual({});
    expect(loaded.drafts).toEqual([]);
    expect(await store.getSession("s-load-prune")).toEqual(loaded);
    expect(await store.getCustomBill("s-load-prune", "cb-old")).toBeNull();
    expect(await store.getCustomBill("s-load-prune", "cb-fresh")).not.toBeNull();
  });
});

describe("session cookie", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    resetConfigCache();
  });

  it("is HttpOnly, SameSite=Lax, 24h on path '/', and not Secure outside production", () => {
    expect(SESSION_COOKIE_NAME).toBe("bb_sid");
    expect(sessionCookieOptions()).toEqual({ httpOnly: true, sameSite: "lax", secure: false, maxAge: 86_400, path: "/" });
  });

  it("is Secure in production", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SESSION_SECRET", "s".repeat(32));
    vi.stubEnv("SIGNING_SECRET", "k".repeat(32));
    resetConfigCache();
    expect(sessionCookieOptions().secure).toBe(true);
  });

  it("carries a fresh random id that verifies", () => {
    const id = createSessionId();
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(createSessionId()).not.toBe(id);
    expect(verifySessionCookie(signSessionCookie(id))).toBe(id);
  });
});

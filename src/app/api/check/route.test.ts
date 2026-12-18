/**
 * POST /api/check through the real handler, budget, store, rate limits and session updates.
 * Only the edges are replaced: the cookie jar (next/headers), `after()`, and the config, which is
 * switched to "live" so the budget path runs. The "live" run itself is the offline pipeline
 * relabelled as live with a made-up cost (no model, no network).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PaymentDraft, RunBillResult } from "@/lib/domain/types";

const cookieJar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name)! } : undefined),
    set: (name: string, value: string) => void cookieJar.set(name, value),
  }),
}));
vi.mock("next/server", () => ({ after: () => undefined }));

const liveSettings = vi.hoisted(() => ({ dailyBudgetUsd: 1, fakeRunCostUsd: 0.01, fakeRunDelayMs: 50 }));
vi.mock("@/lib/platform/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/platform/config")>();
  return { ...actual, getConfig: () => ({ ...actual.getConfig(), offline: false, dailyBudgetUsd: liveSettings.dailyBudgetUsd, replayAtFraction: 0.7 }) };
});
vi.mock("@/lib/agent/pipeline", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/agent/pipeline")>();
  return {
    runBill: async (opts: Parameters<typeof actual.runBill>[0]): Promise<RunBillResult> => {
      const result = await actual.runBill({ ...opts, offline: true });
      await new Promise((resolve) => setTimeout(resolve, liveSettings.fakeRunDelayMs));
      return { ...result, run: { ...result.run, mode: "live", cost: { ...result.run.cost, usd: liveSettings.fakeRunCostUsd } } };
    },
  };
});

const { POST } = await import("./route");
const { dayKey } = await import("@/lib/platform/budget");
const { resetMemoryRateLimiterForTests } = await import("@/lib/platform/limits");
const { SESSION_COOKIE_NAME } = await import("@/lib/platform/session");
const { signSessionCookie } = await import("@/lib/platform/signing");
const { getStore, resetStoreForTests } = await import("@/lib/platform/store");
const { estimateWorstCaseRunUsd } = await import("@/lib/agent/cost");

function checkRequest(billId: string): Request {
  return new Request("http://localhost/api/check", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ billId }) });
}

function useSession(sessionId: string): void {
  cookieJar.set(SESSION_COOKIE_NAME, signSessionCookie(sessionId));
}

beforeEach(() => {
  cookieJar.clear();
  resetStoreForTests();
  resetMemoryRateLimiterForTests();
});

afterEach(() => {
  liveSettings.dailyBudgetUsd = 1;
  liveSettings.fakeRunCostUsd = 0.01;
});

describe("POST /api/check: the daily budget under concurrent requests (WEBSEC-2)", () => {
  it("never spends past the cap, however many checks start at the same moment", async () => {
    const worstCase = estimateWorstCaseRunUsd();
    // Room for exactly two worst-case runs; each run really costs a bit less than its reservation.
    liveSettings.dailyBudgetUsd = worstCase * 2.5;
    liveSettings.fakeRunCostUsd = worstCase * 0.9;
    useSession("sess-budget-race");

    const responses = await Promise.all(Array.from({ length: 10 }, () => POST(checkRequest("bill-02"))));
    const statuses = responses.map((response) => response.status);
    const spent = await getStore().getSpend(dayKey());

    expect(statuses.filter((status) => status === 200)).toHaveLength(2);
    expect(statuses.filter((status) => status === 429)).toHaveLength(8);
    expect(spent).toBeLessThanOrEqual(liveSettings.dailyBudgetUsd);
    expect(spent).toBeCloseTo(2 * liveSettings.fakeRunCostUsd, 10);
  });
});

describe("POST /api/check: what's stored for other sessions to replay (MP-5)", () => {
  it("doesn't store a run that this session's own payments held, so no other session replays a false duplicate hold", async () => {
    const sessionId = "sess-has-harbor-payment";
    useSession(sessionId);
    const uploadedCopyPayment: PaymentDraft = {
      id: "draft-cb-upload",
      billId: "cb-upload",
      vendorId: "v-harbor",
      vendorName: "Harbor Mechanical Supply",
      amountCents: 841_200,
      accountFingerprint: "unused-in-this-test",
      accountLast4: "4471",
      signTier: "individual",
      createdAt: "2026-12-14T09:00:00.000Z",
      status: "scheduled",
      token: "test-token",
    };
    await getStore().updateSession(sessionId, (state) => ({ ...state, drafts: [uploadedCopyPayment] }));

    const response = await POST(checkRequest("bill-01"));
    const body = (await response.json()) as RunBillResult;

    expect(response.status).toBe(200);
    expect(body.run.report.decision.lane).toBe("review");
    expect(body.run.report.decision.reasons.map((reason) => reason.ruleId)).toContain("R-DUP-DRAFT");
    expect(await getStore().getReplay("bill-01")).toBeNull();
  });

  it("still stores a clean live run of a seeded bill", async () => {
    useSession("sess-clean");
    const response = await POST(checkRequest("bill-01"));
    expect(response.status).toBe(200);
    expect((await getStore().getReplay("bill-01"))?.report.decision.lane).toBe("ready");
  });
});

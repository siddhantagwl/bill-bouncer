import { describe, expect, it } from "vitest";
import type { SessionState } from "@/lib/domain/types";
import {
  createMemoryStore,
  customBillStoreKey,
  emptySession,
  REPLAY_TTL_SEC,
  replayStoreKey,
  SESSION_TTL_SEC,
  sessionLockKey,
  sessionStoreKey,
  SPEND_TTL_SEC,
  spendStoreKey,
  VISITOR_BILL_TTL_SEC,
} from "./store";
import { makeAuditEvent, makeBillRun, makeVisitorBill } from "./test-fixtures";

const START_MS = Date.parse("2026-12-14T09:00:00.000Z");

function storeWithClock() {
  const clock = { nowMs: START_MS };
  const store = createMemoryStore({ now: () => clock.nowMs });
  return { store, clock };
}

describe("store keys", () => {
  it("match the design document", () => {
    expect(sessionStoreKey("abc123")).toBe("bb:s:abc123");
    expect(sessionLockKey("abc123")).toBe("bb:lock:abc123");
    expect(customBillStoreKey("abc123", "cb-1")).toBe("bb:cb:abc123:cb-1");
    expect(spendStoreKey("2026-12-14")).toBe("bb:spend:2026-12-14");
    expect(replayStoreKey("bill-01")).toBe("bb:replay:bill-01");
  });

  it("refuse ids that could break out of their key", () => {
    expect(() => sessionStoreKey("a:b")).toThrow(/Invalid session id/);
    expect(() => customBillStoreKey("abc123", "x y")).toThrow(/Invalid bill id/);
    expect(() => sessionStoreKey("")).toThrow(/Invalid session id/);
    expect(() => spendStoreKey("14/12/2026")).toThrow(/YYYY-MM-DD/);
  });
});

describe("memory store: updateSession", () => {
  it("serializes 20 concurrent updates on one session without losing any", async () => {
    const store = createMemoryStore();
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        store.updateSession("s-concurrent", (s) => {
          s.audit.push(makeAuditEvent(`change-${i}`));
        }),
      ),
    );
    const saved = await store.getSession("s-concurrent");
    expect(saved?.audit).toHaveLength(20);
    expect(new Set(saved?.audit.map((e) => e.action)).size).toBe(20);
  });

  it("creates a missing session and stamps updatedAt", async () => {
    const { store, clock } = storeWithClock();
    expect(await store.getSession("s-new")).toBeNull();
    const created = await store.updateSession("s-new", () => undefined);
    expect(created).toEqual(emptySession("s-new", "2026-12-14T09:00:00.000Z"));

    clock.nowMs += 5_000;
    const updated = await store.updateSession("s-new", (s) => {
      s.audit.push(makeAuditEvent("later"));
    });
    expect(updated.createdAt).toBe("2026-12-14T09:00:00.000Z");
    expect(updated.updatedAt).toBe("2026-12-14T09:00:05.000Z");
  });

  it("accepts a returned replacement state", async () => {
    const store = createMemoryStore();
    await store.updateSession("s-replace", (s): SessionState => ({ ...s, audit: [makeAuditEvent("replaced")] }));
    expect((await store.getSession("s-replace"))?.audit.map((e) => e.action)).toEqual(["replaced"]);
  });

  it("hands out private copies, so outside edits don't leak into the store", async () => {
    const store = createMemoryStore();
    const returned = await store.updateSession("s-copy", () => undefined);
    returned.audit.push(makeAuditEvent("not saved"));
    const read = await store.getSession("s-copy");
    read?.audit.push(makeAuditEvent("not saved either"));
    expect((await store.getSession("s-copy"))?.audit).toEqual([]);
  });

  it("saves nothing when the change throws, and keeps serving later updates", async () => {
    const store = createMemoryStore();
    await store.updateSession("s-fail", (s) => {
      s.audit.push(makeAuditEvent("first"));
    });
    await expect(
      store.updateSession("s-fail", (s) => {
        s.audit.push(makeAuditEvent("half-done"));
        throw new Error("change failed");
      }),
    ).rejects.toThrow("change failed");
    await store.updateSession("s-fail", (s) => {
      s.audit.push(makeAuditEvent("second"));
    });
    expect((await store.getSession("s-fail"))?.audit.map((e) => e.action)).toEqual(["first", "second"]);
  });

  it("refuses async changes and id changes", async () => {
    const store = createMemoryStore();
    const asyncChange = (async () => undefined) as unknown as (s: SessionState) => void;
    await expect(store.updateSession("s-guard", asyncChange)).rejects.toThrow(/synchronous change function/);
    await expect(store.updateSession("s-guard", (s) => ({ ...s, id: "someone-else" }))).rejects.toThrow(
      /can't change a session's id/,
    );
    expect(await store.getSession("s-guard")).toBeNull();
  });
});

describe("memory store: expiry", () => {
  it("expires a session 24h after its last write; each write refreshes the TTL", async () => {
    const { store, clock } = storeWithClock();
    await store.updateSession("s-ttl", () => undefined);

    clock.nowMs = START_MS + SESSION_TTL_SEC * 1000 - 1;
    expect(await store.getSession("s-ttl")).not.toBeNull();
    await store.updateSession("s-ttl", () => undefined);

    clock.nowMs = START_MS + SESSION_TTL_SEC * 1000 + 60_000;
    expect(await store.getSession("s-ttl")).not.toBeNull();

    clock.nowMs = START_MS + 2 * SESSION_TTL_SEC * 1000;
    expect(await store.getSession("s-ttl")).toBeNull();
  });

  it("starts from an empty session once the old one expired", async () => {
    const { store, clock } = storeWithClock();
    await store.updateSession("s-reborn", (s) => {
      s.audit.push(makeAuditEvent("old"));
    });
    clock.nowMs = START_MS + SESSION_TTL_SEC * 1000;
    const fresh = await store.updateSession("s-reborn", () => undefined);
    expect(fresh.audit).toEqual([]);
    expect(fresh.createdAt).toBe(new Date(clock.nowMs).toISOString());
  });

  it("keeps a visitor bill for exactly its TTL", async () => {
    const { store, clock } = storeWithClock();
    const bill = makeVisitorBill("cb-ttl");
    await store.putCustomBill("s-1", bill, VISITOR_BILL_TTL_SEC);

    clock.nowMs = START_MS + VISITOR_BILL_TTL_SEC * 1000 - 1;
    expect(await store.getCustomBill("s-1", "cb-ttl")).toEqual(bill);
    expect(await store.getCustomBill("s-other", "cb-ttl")).toBeNull();

    clock.nowMs = START_MS + VISITOR_BILL_TTL_SEC * 1000;
    expect(await store.getCustomBill("s-1", "cb-ttl")).toBeNull();
  });

  it("honours a custom TTL and deletes on request", async () => {
    const { store, clock } = storeWithClock();
    await store.putCustomBill("s-1", makeVisitorBill("cb-short"), 90);
    await store.putCustomBill("s-1", makeVisitorBill("cb-delete"), VISITOR_BILL_TTL_SEC);
    await store.deleteCustomBill("s-1", "cb-delete");
    expect(await store.getCustomBill("s-1", "cb-delete")).toBeNull();

    clock.nowMs = START_MS + 89_000;
    expect(await store.getCustomBill("s-1", "cb-short")).not.toBeNull();
    clock.nowMs = START_MS + 90_000;
    expect(await store.getCustomBill("s-1", "cb-short")).toBeNull();

    await expect(store.putCustomBill("s-1", makeVisitorBill("cb-bad"), 0)).rejects.toThrow(/positive number/);
  });

  it("adds spend per day and forgets it after 3 days", async () => {
    const { store, clock } = storeWithClock();
    expect(await store.getSpend("2026-12-14")).toBe(0);
    expect(await store.addSpend("2026-12-14", 0.25)).toBe(0.25);
    expect(await store.addSpend("2026-12-14", 0.5)).toBe(0.75);
    expect(await store.getSpend("2026-12-14")).toBe(0.75);
    expect(await store.getSpend("2026-12-15")).toBe(0);

    clock.nowMs = START_MS + SPEND_TTL_SEC * 1000;
    expect(await store.getSpend("2026-12-14")).toBe(0);
    await expect(store.addSpend("2026-12-14", Number.NaN)).rejects.toThrow(/finite/);
  });

  it("does not lose spend when increments race", async () => {
    const store = createMemoryStore();
    await Promise.all(Array.from({ length: 10 }, () => store.addSpend("2026-12-14", 0.125)));
    expect(await store.getSpend("2026-12-14")).toBe(1.25);
  });

  it("keeps a replay for 7 days", async () => {
    const { store, clock } = storeWithClock();
    const run = makeBillRun("bill-01");
    expect(await store.getReplay("bill-01")).toBeNull();
    await store.setReplay("bill-01", run);
    expect(await store.getReplay("bill-01")).toEqual(run);

    clock.nowMs = START_MS + REPLAY_TTL_SEC * 1000 - 1;
    expect(await store.getReplay("bill-01")).not.toBeNull();
    clock.nowMs = START_MS + REPLAY_TTL_SEC * 1000;
    expect(await store.getReplay("bill-01")).toBeNull();
  });
});

/**
 * POST /api/bills (PDF upload) and POST /api/call through the real handlers, session and store.
 * Only the cookie jar is replaced. Offline (tests never call a model).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildSharedContentBombPdf } from "@/lib/intake/test-support/hostile-pdfs";

const cookieJar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name)! } : undefined),
    set: (name: string, value: string) => void cookieJar.set(name, value),
  }),
}));

const { POST: postBill } = await import("./route");
const { POST: postCall } = await import("../call/route");
const { resetMemoryRateLimiterForTests } = await import("@/lib/platform/limits");
const { getStore, resetStoreForTests } = await import("@/lib/platform/store");
const { SESSION_COOKIE_NAME } = await import("@/lib/platform/session");
const { signSessionCookie } = await import("@/lib/platform/signing");

function uploadRequest(bytes: Uint8Array): Request {
  const form = new FormData();
  form.set("file", new File([Buffer.from(bytes)], "invoice.pdf", { type: "application/pdf" }));
  return new Request("http://localhost/api/bills", { method: "POST", body: form });
}

beforeEach(() => {
  cookieJar.clear();
  resetStoreForTests();
  resetMemoryRateLimiterForTests();
});

describe("POST /api/bills with a PDF that expands into far more than a bill (WEBSEC-1)", () => {
  it("is refused at upload with a plain message, and nothing is stored", async () => {
    cookieJar.set(SESSION_COOKIE_NAME, signSessionCookie("sess-upload-bomb"));
    const response = await postBill(uploadRequest(buildSharedContentBombPdf({ inflatedBytes: 50 * 1024 * 1024, pages: 20 })));
    expect(response.status).toBe(415);
    const body = (await response.json()) as { error: string; message: string };
    expect(body.error).toBe("pdf-not-readable");
    expect(body.message).toContain("can't read that PDF automatically");
    expect(await getStore().getSession("sess-upload-bomb")).toBeNull();
  });
});

describe("POST /api/call before the bill was checked (MP-4)", () => {
  it("answers 409 'check it first' instead of a scripted call that could vouch for a scam", async () => {
    cookieJar.set(SESSION_COOKIE_NAME, signSessionCookie("sess-call-first"));
    const response = await postCall(new Request("http://localhost/api/call", { method: "POST", body: JSON.stringify({ billId: "bill-08" }) }));
    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: string; message: string };
    expect(body.error).toBe("not-checked");
    expect(body.message).toBe("Check this bill first, so we know what to ask the supplier about.");
    expect((await getStore().getSession("sess-call-first"))?.calls ?? []).toEqual([]);
  });
});

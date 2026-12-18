/**
 * POST /api/reset through the real handler, session and store; only the cookie jar is replaced.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const cookieJar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name)! } : undefined),
    set: (name: string, value: string) => void cookieJar.set(name, value),
  }),
}));

const { POST } = await import("./route");
const { RATE_LIMIT_RULES, resetMemoryRateLimiterForTests } = await import("@/lib/platform/limits");
const { resetStoreForTests } = await import("@/lib/platform/store");

function resetRequest(): Request {
  return new Request("http://localhost/api/reset", { method: "POST" });
}

beforeEach(() => {
  cookieJar.clear();
  resetStoreForTests();
  resetMemoryRateLimiterForTests();
});

describe("POST /api/reset (WEBSEC-5)", () => {
  it("is rate limited per client, so a loop can't mint sessions without end", async () => {
    const allowed = RATE_LIMIT_RULES.reset.tokens;
    for (let attempt = 0; attempt < allowed; attempt += 1) {
      expect((await POST(resetRequest())).status).toBe(200);
    }
    const refused = await POST(resetRequest());
    expect(refused.status).toBe(429);
    expect(((await refused.json()) as { error: string }).error).toBe("rate-limited");
  });
});

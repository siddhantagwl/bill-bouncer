import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isLikelyBot, shouldCheckBotId } from "./botid";
import { resetConfigCache } from "./config";

const checkBotIdMock = vi.hoisted(() => vi.fn());

vi.mock("botid/server", () => ({ checkBotId: checkBotIdMock }));

function stubProduction(): void {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("SESSION_SECRET", "s".repeat(32));
  vi.stubEnv("SIGNING_SECRET", "k".repeat(32));
  resetConfigCache();
}

beforeEach(() => {
  checkBotIdMock.mockReset();
  resetConfigCache();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetConfigCache();
});

describe("isLikelyBot", () => {
  it("never asks BotID outside production", async () => {
    vi.stubEnv("VERCEL", "1");
    expect(shouldCheckBotId()).toBe(false);
    expect(await isLikelyBot()).toBe(false);
    expect(checkBotIdMock).not.toHaveBeenCalled();
  });

  it("never asks BotID in production off Vercel", async () => {
    stubProduction();
    vi.stubEnv("VERCEL", "");
    expect(await isLikelyBot()).toBe(false);
    expect(checkBotIdMock).not.toHaveBeenCalled();
  });

  it("returns BotID's verdict in production on Vercel", async () => {
    stubProduction();
    vi.stubEnv("VERCEL", "1");
    checkBotIdMock.mockResolvedValueOnce({ isBot: true, isHuman: false, isVerifiedBot: false, bypassed: false });
    expect(await isLikelyBot()).toBe(true);
    checkBotIdMock.mockResolvedValueOnce({ isBot: false, isHuman: true, isVerifiedBot: false, bypassed: false });
    expect(await isLikelyBot()).toBe(false);
    expect(checkBotIdMock).toHaveBeenCalledTimes(2);
  });
});

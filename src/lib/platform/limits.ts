/**
 * Per-client rate limits. Upstash Ratelimit in production, in-memory sliding window locally.
 * OWNER: platform module.
 *
 * Defaults: run 40/day, custom 5/hour, sign 60/hour, call 30/hour.
 */
export type LimitKind = "run" | "custom" | "sign" | "call";

export type LimitResult = { ok: true } | { ok: false; retryAfterSec: number };

export async function checkRateLimit(_kind: LimitKind, _key: string): Promise<LimitResult> {
  throw new Error("not implemented: platform.checkRateLimit");
}

/** Client identity for limits: first x-forwarded-for hop, else x-real-ip, else 'local'. */
export function clientKey(_req: Request): string {
  throw new Error("not implemented: platform.clientKey");
}

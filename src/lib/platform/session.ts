/**
 * Signed session cookie + session loading. Route handlers only (uses next/headers cookies()).
 * OWNER: platform module.
 */
import type { SessionState } from "@/lib/domain/types";

/** Reads the signed 'bb_sid' cookie, or creates a new session id and sets the cookie (HttpOnly, SameSite=Lax, 24h). */
export async function getSessionId(): Promise<string> {
  throw new Error("not implemented: platform.getSessionId");
}

/** Starts a fresh session: new id, new cookie. */
export async function resetSessionId(): Promise<string> {
  throw new Error("not implemented: platform.resetSessionId");
}

/**
 * Loads the session (creating it if missing) and prunes visitor bills older than 1 hour,
 * together with their runs and drafts, and deletes their stored bill keys.
 */
export async function loadSession(_id: string): Promise<SessionState> {
  throw new Error("not implemented: platform.loadSession");
}

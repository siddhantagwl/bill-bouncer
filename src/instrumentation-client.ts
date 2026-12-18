/**
 * Client instrumentation: runs in the browser before the app becomes interactive.
 * OWNER: platform module.
 *
 * Vercel BotID attaches an invisible challenge to the protected requests; the matching server
 * check is `isLikelyBot()` (src/lib/platform/botid.ts). The expensive routes are POST /api/check
 * (model calls) and POST /api/bills (PDF parsing). The other POST routes are listed too, because
 * every POST handler runs the server check, and a request without the challenge would be judged
 * a bot. In development, initBotId() skips the browser challenge.
 */
import { initBotId } from "botid/client/core";

initBotId({
  protect: [
    { path: "/api/check", method: "POST" },
    { path: "/api/bills", method: "POST" },
    { path: "/api/sign", method: "POST" },
    { path: "/api/call", method: "POST" },
    { path: "/api/reset", method: "POST" },
  ],
});

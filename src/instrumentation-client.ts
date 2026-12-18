/**
 * Client instrumentation: runs in the browser before the app becomes interactive.
 * OWNER: platform module.
 *
 * Vercel BotID attaches an invisible challenge to the protected requests; the matching server
 * check is `isLikelyBot()` (src/lib/platform/botid.ts). The expensive routes are POST /api/check
 * (model calls) and POST /api/bills (PDF parsing). The other POST routes are listed too, because
 * every POST handler runs the server check, and a request without the challenge would be judged
 * a bot.
 *
 * BotID's challenge scripts are served by Vercel's edge, so the browser side only starts on Vercel
 * deployments (Vercel sets NEXT_PUBLIC_VERCEL_ENV at build time). Elsewhere (local `next start`,
 * other hosts) those scripts 404 and protected requests would wait forever; the server check is
 * skipped there too (it only runs when VERCEL is set), so both sides agree. In development,
 * initBotId() skips the browser challenge on its own.
 */
import { initBotId } from "botid/client/core";

if (process.env.NEXT_PUBLIC_VERCEL_ENV) {
  initBotId({
    protect: [
      { path: "/api/check", method: "POST" },
      { path: "/api/bills", method: "POST" },
      { path: "/api/sign", method: "POST" },
      { path: "/api/call", method: "POST" },
      { path: "/api/reset", method: "POST" },
    ],
  });
}

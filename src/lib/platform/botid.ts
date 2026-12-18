/**
 * Vercel BotID (Basic). OWNER: platform module.
 *
 * The browser side is `initBotId()` in src/instrumentation-client.ts, which attaches a challenge
 * to the protected POST routes. The server check only means something on a Vercel deployment,
 * so it runs only in production on Vercel (process.env.VERCEL); everywhere else nobody is a bot.
 */
import { checkBotId } from "botid/server";
import { getConfig } from "./config";

export function shouldCheckBotId(): boolean {
  return getConfig().isProduction && Boolean(process.env.VERCEL);
}

/** True if the current request looks like a bot. Always false outside production. */
export async function isLikelyBot(): Promise<boolean> {
  if (!shouldCheckBotId()) return false;
  const verification = await checkBotId();
  return verification.isBot;
}

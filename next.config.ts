import type { NextConfig } from "next";

const isDevelopment = process.env.NODE_ENV === "development";

/**
 * Content-Security-Policy for every app page and API route (the email and PDF routes set their
 * own, stricter one). No nonces, so Next's inline scripts need 'unsafe-inline'; scripts from other
 * origins are still refused (BotID's script is served from this origin). The bill PDF is shown in
 * an <object> and the email in a sandboxed <iframe>, both from this origin. Nobody may frame us.
 */
const APP_CONTENT_SECURITY_POLICY = [
  `script-src 'self' 'unsafe-inline'${isDevelopment ? " 'unsafe-eval'" : ""}`,
  "object-src 'self'",
  "frame-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

/** Every path except /api/bills/<id>/email and /api/bills/<id>/pdf (shown inside our own pages). */
const APP_PATHS_EXCEPT_EMBEDDED_BILLS = "/((?!api/bills/[^/]+/(?:email|pdf)).*)";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [
      {
        source: APP_PATHS_EXCEPT_EMBEDDED_BILLS,
        headers: [
          { key: "Content-Security-Policy", value: APP_CONTENT_SECURITY_POLICY },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;

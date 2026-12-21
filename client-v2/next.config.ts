import type { NextConfig } from "next";
import { robotsHeaders } from "./src/contracts/robots";

const config: NextConfig = {
  ...(process.env.SPAN_STANDALONE === "1" ? { output: "standalone" } : {}),
  poweredByHeader: false,
  devIndicators: false,
  turbopack: { root: process.cwd() },
  // forbidden() gives denied public documents a real 403 (src/server/public-content/visibility.ts).
  experimental: { authInterrupts: true },
  async headers() {
    const [all, ...followed] = robotsHeaders();
    return [
      {
        ...all,
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          ...all.headers,
        ],
      },
      ...followed,
    ];
  },
};
export default config;

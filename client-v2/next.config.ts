import type { NextConfig } from "next";
import { PHASE_PRODUCTION_BUILD } from "next/constants";
import { releaseProblems } from "./src/contracts/media";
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

/**
 * Release builds (Dockerfile, netlify.toml: EB_RELEASE_BUILD=1) must compile in every public
 * setting, including the exact signed media values, or the build fails here instead of shipping
 * a client whose uploads cannot work.
 */
export default function nextConfig(phase: string): NextConfig {
  if (
    phase === PHASE_PRODUCTION_BUILD &&
    process.env.EB_RELEASE_BUILD === "1"
  ) {
    // EB_FIXTURE_BUILD=1 is set only by the offline rehearsals (tests/hosting): their loopback API
    // and reserved storage names would never pass the release origin check.
    const fixture = process.env.EB_FIXTURE_BUILD === "1";
    if (fixture)
      console.warn(
        "EB_FIXTURE_BUILD=1: loopback and reserved origins allowed. Never deploy this artifact.",
      );
    const problems = releaseProblems(process.env, { fixture });
    if (problems.length)
      throw new Error(
        "Release build configuration is incomplete (docs/RELEASE.md §2):\n- " +
          problems.join("\n- "),
      );
  }
  return config;
}

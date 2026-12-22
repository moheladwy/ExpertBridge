import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { Icon } from "@/design-system/identity";
import { Site } from "@/features/site";
import { OakPlate } from "@/features/art";
import { FeatureTrio } from "@/features/feature-trio";
import { FeaturedPost, OpenWork } from "@/features/showcase";
import { showcase } from "@/server/public-content/landing";

// Rendered per request with runtime settings (SERVER_API_URL is never needed at build time).
// The showcase reads bypass the fetch cache, so ISR here failed at regeneration with a
// static-to-dynamic error. The showcase streams in after the document (#413 §4): the first byte
// never waits for its feed and visibility reads.
export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "ExpertBridge · Ask, hire and deliver skilled work",
  description:
    "Bring a question to the community. Compare ideas, find a local expert and agree on a price.",
};

export default function Landing() {
  return (
    <Site>
      <div className="stack airy">
        <section className="hero cover" aria-labelledby="landing-title">
          <div className="stack airy">
            <span className="mono upper">ExpertBridge / Community</span>
            <h1 id="landing-title">Who knows how to build this?</h1>
            <p>
              Bring a question to the community. Compare ideas, find a local
              expert and agree on a price.
            </p>
            <div className="actions">
              <Link className="btn" href="/search/u">
                <Icon name="search" />
                Find an expert
              </Link>
              <Link className="action" href="/signup">
                <Icon name="arrow-right" />
                Join ExpertBridge
              </Link>
            </div>
          </div>
          <OakPlate />
        </section>
        <FeatureTrio />
        {/* The last block, so its arrival moves nothing above it. */}
        <Suspense fallback={null}>
          <Showcase />
        </Suspense>
      </div>
    </Site>
  );
}

/** Proven at this render; restorations are proven again in the browser (features/showcase). */
async function Showcase() {
  const { post, jobs } = await showcase();
  if (post.rows.length === 0 && jobs.rows.length === 0) return null;
  return (
    <div className="layout">
      <FeaturedPost post={post} />
      <OpenWork jobs={jobs} aside />
    </div>
  );
}

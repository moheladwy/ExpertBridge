import type { Metadata } from "next";
import Link from "next/link";
import { Icon } from "@/design-system/identity";
import { Site } from "@/features/site";
import { OakPlate } from "@/features/art";
import { FeatureTrio } from "@/features/feature-trio";
import { showcase } from "@/server/public-content/landing";

// Rendered per request with runtime settings (SERVER_API_URL is never needed at build time).
// The showcase reads bypass the fetch cache, so ISR here failed at regeneration with a
// static-to-dynamic error; the per-process showcase memo (five minutes) bounds upstream reads.
export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "ExpertBridge · Ask, hire and deliver skilled work",
  description:
    "Bring a question to the community. Compare ideas, find a local expert and agree on a price.",
};

export default async function Landing() {
  const { post, jobs } = await showcase();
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
        {(post || jobs.length > 0) && (
          <div className="layout">
            {post && (
              <div className="stack airy">
                <h2>From the community</h2>
                <article className="stack card">
                  <div className="by">
                    <span className="avatar" aria-hidden="true">
                      {post.initials || "?"}
                    </span>
                    <div>
                      <b>
                        <bdi>{post.by}</bdi>
                      </b>
                    </div>
                  </div>
                  <h3>
                    <Link
                      className="titleBtn"
                      href={"/posts/" + post.id}
                      dir="auto"
                    >
                      {post.title}
                    </Link>
                  </h3>
                  <p dir="auto">{post.excerpt}</p>
                  {post.tags.length > 0 && (
                    <ul className="chips" aria-label="Topics">
                      {post.tags.map((t) => (
                        <li className="chip" key={t}>
                          {t}
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className="posttool divide">
                    <span className="tool">
                      <Icon name="arrow-up" />
                      {post.votes} net votes
                    </span>
                    <Link
                      className="tool"
                      href={"/posts/" + post.id + "#replies"}
                    >
                      <Icon name="message-square" />
                      {post.replies} {post.replies === 1 ? "reply" : "replies"}
                    </Link>
                  </div>
                </article>
              </div>
            )}
            {jobs.length > 0 && (
              <aside className="stack airy" aria-label="Open work">
                <section className="stack card">
                  <div className="between">
                    <h2 className="eb-h3">Open work</h2>
                    <Icon name="briefcase-business" />
                  </div>
                  {jobs.map((job) => (
                    <div className="stack snug divide" key={job.id}>
                      <Link className="topic" href={"/job/" + job.id}>
                        {job.title}
                      </Link>
                      <small>
                        {job.area} · {job.budget}
                      </small>
                    </div>
                  ))}
                  <Link className="btn outline" href="/jobs">
                    See all jobs
                  </Link>
                </section>
              </aside>
            )}
          </div>
        )}
      </div>
    </Site>
  );
}

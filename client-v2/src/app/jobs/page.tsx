import type { Metadata } from "next";
import Link from "next/link";
import { Site } from "@/features/site";
import { JobsFeed } from "@/features/jobs/jobs-feed";
import { Related } from "@/features/related";

export const metadata: Metadata = {
  title: "Find work | ExpertBridge",
  description: "Open jobs from people who need skilled work done.",
};

export default function Jobs() {
  return (
    <Site>
      <div className="layout">
        <JobsFeed />
        <aside className="stack airy">
          <form
            className="stack card"
            action="/search/jobs"
            method="get"
            role="search"
          >
            <h2 className="eb-h3">Search jobs</h2>
            <div className="field">
              <label htmlFor="job-search">Search</label>
              <input
                id="job-search"
                name="query"
                type="search"
                maxLength={200}
              />
            </div>
            <button type="submit" className="btn">
              Search
            </button>
            <Link className="action" href="/search/jobs">
              More filters
            </Link>
          </form>
          <section className="stack card">
            <h2 className="eb-h3">Your projects</h2>
            <Link className="btn outline" href="/my-jobs">
              My jobs
            </Link>
            <Link className="btn outline" href="/offers">
              Review offers
            </Link>
          </section>
          <Related kind="suggested-posts" />
          <Related kind="suggested-experts" />
          <Related kind="top-experts" />
        </aside>
      </div>
    </Site>
  );
}

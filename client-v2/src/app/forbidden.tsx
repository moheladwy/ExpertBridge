import Link from "next/link";
import { Site } from "@/features/site";

// A real 403 for public documents the API denies to anonymous readers; no content or metadata.
export default function Forbidden() {
  return (
    <Site>
      <section
        className="stack card eb-missing"
        aria-labelledby="forbidden-title"
      >
        <span className="mono upper">403</span>
        <h1 id="forbidden-title">This page is restricted</h1>
        <p>You don’t have access to this page.</p>
        <div className="actions">
          <Link className="btn" href="/home">
            Go to the community
          </Link>
          <Link className="btn outline" href="/jobs">
            Browse jobs
          </Link>
        </div>
      </section>
    </Site>
  );
}

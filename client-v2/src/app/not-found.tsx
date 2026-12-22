import Link from "next/link";
import { Site } from "@/features/site";

// C28: a real 404 status with the site chrome; protected failures render inside their own pages.
export default function Missing() {
  return (
    <Site>
      <section
        className="stack card eb-missing"
        aria-labelledby="missing-title"
      >
        <span className="mono upper">404</span>
        <h1 id="missing-title">Page not found</h1>
        <p>This link may be incorrect, or the page may have been removed.</p>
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

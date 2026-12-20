import Link from "next/link";
import { Icon } from "@/design-system/identity";
import { showcase } from "@/server/public-content/landing";
import type { RelatedKind } from "@/contracts/related";
import { Related } from "../related";

/** C02/C06 side column: public open work from the anonymous job feed; hidden on failure. */
export async function CommunityAside({
  related = [],
  id,
}: { related?: RelatedKind[]; id?: string } = {}) {
  const { jobs } = await showcase();
  return (
    <aside className="stack airy" aria-label="More on ExpertBridge">
      {related.map((kind) => (
        <Related key={kind} kind={kind} id={id} />
      ))}
      <section className="stack card">
        <h2 className="eb-h3">People to meet</h2>
        <p className="small muted">
          Find experts by skill, area and past answers.
        </p>
        <Link className="action" href="/search/u">
          <Icon name="search" />
          Find more experts
        </Link>
      </section>
      {jobs.length > 0 && (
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
      )}
    </aside>
  );
}

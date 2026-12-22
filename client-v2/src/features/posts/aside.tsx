import { Suspense } from "react";
import Link from "next/link";
import { Icon } from "@/design-system/identity";
import { openWork } from "@/server/public-content/landing";
import type { RelatedKind } from "@/contracts/related";
import { Related } from "../related";
import { OpenWork } from "../showcase";

/**
 * C02/C06 side column. The static parts render with the document; the open-work list streams in
 * afterwards, so the document's first byte never waits for the showcase reads (each render
 * re-proves job visibility, #413 K5). It is the last block, so its arrival moves nothing above it.
 */
export function CommunityAside({
  related = [],
  id,
}: { related?: RelatedKind[]; id?: string } = {}) {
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
      <Suspense fallback={null}>
        <ProvenOpenWork exclude={id} />
      </Suspense>
    </aside>
  );
}

/**
 * Public open work from the anonymous job feed (the post feed is not read here), proven at this
 * render; a restored render proves each row again (#413 L1). Hidden on failure or when empty.
 * On a job's own document the job itself is left out: it is already the page, and its title
 * must not travel in the side column's stream (a withheld document carries none of it).
 */
async function ProvenOpenWork({ exclude }: { exclude?: string }) {
  const jobs = await openWork();
  const rows = exclude ? jobs.rows.filter((j) => j.id !== exclude) : jobs.rows;
  return rows.length > 0 ? <OpenWork jobs={{ ...jobs, rows }} /> : null;
}

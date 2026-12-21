"use client";
import Link from "next/link";
import { Icon } from "@/design-system/identity";
import type { Featured, OpenJob } from "@/contracts/landing";
import { asidePriority, useServerProven } from "./visibility";

type Proven<T> = { token: string; rows: T[] };

/**
 * C01 "From the community". The server proved the post in this render; a restoration of the
 * render (Back, forward) proves it again before it shows, and a newer denial hides it (#413 L1).
 */
export function FeaturedPost({ post }: { post: Proven<Featured> }) {
  const proven = useServerProven(
    "post",
    post.rows.map((p) => p.id),
    post.token,
  );
  const shown = post.rows.filter((p) => proven.visible.includes(p.id));
  if (shown.length === 0) return null;
  return (
    <div className="stack airy">
      <h2>From the community</h2>
      {shown.map((p) => (
        <article className="stack card" key={p.id}>
          <div className="by">
            <span className="avatar" aria-hidden="true">
              {p.initials || "?"}
            </span>
            <div>
              <b>
                <bdi>{p.by}</bdi>
              </b>
            </div>
          </div>
          <h3>
            <Link className="titleBtn" href={"/posts/" + p.id} dir="auto">
              {p.title}
            </Link>
          </h3>
          <p dir="auto">{p.excerpt}</p>
          {p.tags.length > 0 && (
            <ul className="chips" aria-label="Topics">
              {p.tags.map((t) => (
                <li className="chip" key={t}>
                  {t}
                </li>
              ))}
            </ul>
          )}
          <div className="posttool divide">
            <span className="tool">
              <Icon name="arrow-up" />
              {p.votes} net votes
            </span>
            <Link className="tool" href={"/posts/" + p.id + "#replies"}>
              <Icon name="message-square" />
              {p.replies} {p.replies === 1 ? "reply" : "replies"}
            </Link>
          </div>
        </article>
      ))}
    </div>
  );
}

/**
 * Open work from the anonymous job feed (landing and the community side column). Each row was
 * proven by this server render; a restored render proves each row again, in order, before it
 * shows, and the card disappears when none is public (#413 L1, K5).
 */
export function OpenWork({
  jobs,
  aside = false,
}: {
  jobs: Proven<OpenJob>;
  /** In the landing layout the card is its own labelled side column. */
  aside?: boolean;
}) {
  const proven = useServerProven(
    "job",
    jobs.rows.map((j) => j.id),
    jobs.token,
    asidePriority,
  );
  const shown = proven.visible
    .map((id) => jobs.rows.find((j) => j.id === id))
    .filter((j): j is OpenJob => !!j);
  if (shown.length === 0) return null;
  const card = (
    <section className="stack card">
      <div className="between">
        <h2 className="eb-h3">Open work</h2>
        <Icon name="briefcase-business" />
      </div>
      {shown.map((job) => (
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
  );
  return aside ? (
    <aside className="stack airy" aria-label="Open work">
      {card}
    </aside>
  ) : (
    card
  );
}

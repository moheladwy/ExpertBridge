"use client";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { trustedOrigin } from "@/contracts/origin";
import type { FeedPost } from "@/contracts/post";
import {
  mergePage,
  type HistoryComment,
  type PublicProfile,
} from "@/contracts/profile";
import { useAccess } from "../access";
import { ago } from "../posts/post-card";
import { ExactTime } from "../exact-time";

type Tab = "questions" | "answers" | "skills";
type Rows =
  | { kind: "questions"; rows: FeedPost[] }
  | { kind: "answers"; rows: HistoryComment[] };
type Slot = {
  /** Session, profile and tab that own these rows; anything else is discarded. */
  key: string;
  rows: Rows;
  page: number;
  totalPages: number;
  /** The page whose read failed; rows already shown stay visible. */
  failed: number | null;
};

/** Paged public history. It reads only this profile's public posts and answers. */
export function ProfileHistory({ profile }: { profile: PublicProfile }) {
  const params = useSearchParams();
  const path = usePathname();
  const access = useAccess();
  const session = access.kind === "ready" ? access.session : null;
  const tab: Tab =
    params.get("tab") === "answers"
      ? "answers"
      : params.get("tab") === "skills"
        ? "skills"
        : "questions";
  const [slot, setSlot] = useState<Slot | null>(null);
  const [loading, setLoading] = useState(false);
  const key = JSON.stringify([session?.key ?? "guest", profile.id, tab]);
  const owner = useRef(key);
  // The one request that may still change this view, identified by the request itself as well
  // as its key. Leaving a tab abandons its request, so returning to the same tab starts a new
  // one: an older reply for that key (success, failure or finally) is then ignored.
  const inflight = useRef<{ key: string } | null>(null);
  useLayoutEffect(() => {
    owner.current = key;
  }, [key]);
  const api = trustedOrigin(process.env.NEXT_PUBLIC_API_URL);
  const load = useCallback(
    async (page: number) => {
      if (tab === "skills" || inflight.current?.key === key) return;
      const request = { key };
      inflight.current = request;
      const current = () =>
        inflight.current === request && owner.current === key;
      setLoading(true);
      try {
        const p = await import("@/browser/profiles");
        const result =
          tab === "questions"
            ? ({
                kind: "questions",
                ...(await p.profilePosts(session, api, profile.id, page)),
              } as const)
            : ({
                kind: "answers",
                ...(await p.profileAnswers(session, api, profile.id, page)),
              } as const);
        if (!current()) return;
        setSlot((now) => {
          const prev = now && now.key === key ? now.rows.rows : [];
          const rows = mergePage(prev as never[], page, result.rows as never[]);
          return {
            key,
            rows: { kind: result.kind, rows } as Rows,
            page: result.page,
            totalPages: result.totalPages,
            failed: null,
          };
        });
      } catch {
        if (!current()) return;
        setSlot((now) =>
          now && now.key === key
            ? { ...now, failed: page }
            : {
                key,
                rows: { kind: tab, rows: [] } as Rows,
                page: 0,
                totalPages: 1,
                failed: page,
              },
        );
      } finally {
        if (inflight.current === request) {
          inflight.current = null;
          if (owner.current === key) setLoading(false);
        }
      }
    },
    [tab, session, api, profile.id, key],
  );
  useEffect(() => {
    inflight.current = null;
    const frame = requestAnimationFrame(() => void load(1));
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [load]);
  const current = slot && slot.key === key ? slot : null;
  const href = (t: Tab) => (t === "questions" ? path : `${path}?tab=${t}`);
  const rows = current?.rows.rows ?? [];
  return (
    <section className="stack airy" aria-label="Activity">
      <nav className="tabs" aria-label="Profile sections">
        {(["questions", "answers", "skills"] as const).map((t) => (
          <Link
            key={t}
            className={t === tab ? "tab selected" : "tab"}
            aria-current={t === tab ? "page" : undefined}
            href={href(t)}
            replace
            scroll={false}
          >
            {t === "questions"
              ? "Questions"
              : t === "answers"
                ? "Answers"
                : "Skills"}
          </Link>
        ))}
      </nav>
      {tab === "skills" ? (
        profile.skills.length ? (
          <ul className="chips eb-chiplist" aria-label="Skills">
            {profile.skills.map((s) => (
              <li className="chip" key={s}>
                <bdi>{s}</bdi>
              </li>
            ))}
          </ul>
        ) : (
          <p className="stack card muted">No skills listed yet.</p>
        )
      ) : !current ? (
        <p role="status" className="muted">
          Loading…
        </p>
      ) : (
        <>
          {rows.length === 0 && current.failed === null && (
            <p className="stack card muted">
              {tab === "questions" ? "No questions yet." : "No answers yet."}
            </p>
          )}
          {current.rows.kind === "questions"
            ? current.rows.rows.map((post) => (
                <article className="stack card" key={post.id}>
                  <small>
                    {post.createdAt ? (
                      <ExactTime iso={post.createdAt} label={ago} />
                    ) : null}
                  </small>
                  <h3 className="eb-h3">
                    <Link
                      className="titleBtn"
                      href={"/posts/" + post.id}
                      dir="auto"
                    >
                      {post.title}
                    </Link>
                  </h3>
                  <p className="eb-clamp" dir="auto">
                    {post.content}
                  </p>
                  <small>
                    {post.upvotes - post.downvotes} net votes · {post.replies}{" "}
                    {post.replies === 1 ? "reply" : "replies"}
                  </small>
                </article>
              ))
            : current.rows.rows.map((c) => (
                <article className="stack card" key={c.id}>
                  <small>
                    {c.createdAt ? (
                      <>
                        Answered <ExactTime iso={c.createdAt} label={ago} />
                      </>
                    ) : (
                      "Answer"
                    )}
                  </small>
                  {c.postId ? (
                    <Link
                      className="topic"
                      href={`/posts/${c.postId}#replies`}
                      dir="auto"
                    >
                      {c.postTitle || "View question"}
                    </Link>
                  ) : c.jobPostingId ? (
                    <Link
                      className="topic"
                      href={`/job/${c.jobPostingId}#questions`}
                    >
                      View job
                    </Link>
                  ) : null}
                  <p className="eb-clamp" dir="auto">
                    {c.content}
                  </p>
                  <small>
                    {c.score} {Math.abs(c.score) === 1 ? "vote" : "votes"} on
                    this answer
                  </small>
                </article>
              ))}
          {current.failed !== null ? (
            <div className="stack card" role="alert">
              <p>
                {rows.length
                  ? "More history could not load."
                  : "This history could not load."}
              </p>
              <button
                type="button"
                className="btn outline"
                disabled={loading}
                onClick={() => void load(current.failed ?? 1)}
              >
                Try again
              </button>
            </div>
          ) : (
            current.page < current.totalPages && (
              <button
                type="button"
                className="btn outline"
                disabled={loading}
                aria-busy={loading || undefined}
                onClick={() => void load(current.page + 1)}
              >
                {loading ? "Loading…" : "Show more"}
              </button>
            )
          )}
        </>
      )}
    </section>
  );
}

"use client";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { trustedOrigin } from "@/contracts/origin";
import type { FeedPost } from "@/contracts/post";
import type { HistoryComment, PublicProfile } from "@/contracts/profile";
import { useAccess } from "../access";
import { ago } from "../posts/post-card";

type Tab = "questions" | "answers" | "skills";
type Rows =
  | { kind: "questions"; rows: FeedPost[] }
  | { kind: "answers"; rows: HistoryComment[] };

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
  const [data, setData] = useState<{
    key: string;
    rows: Rows;
    page: number;
    totalPages: number;
  } | null>(null);
  const [state, setState] = useState<"loading" | "idle" | "error">("loading");
  const key = profile.id + tab;
  const api = trustedOrigin(process.env.NEXT_PUBLIC_API_URL);
  const load = useCallback(
    async (page: number) => {
      if (tab === "skills") return;
      try {
        const p = await import("@/browser/profiles");
        const result =
          tab === "questions"
            ? await p.profilePosts(session, api, profile.id, page)
            : await p.profileAnswers(session, api, profile.id, page);
        setData((now) => {
          const prev = now && now.key === key ? now.rows.rows : [];
          const rows = (
            page === 1 ? result.rows : [...prev, ...result.rows]
          ) as never[];
          return {
            key,
            rows: { kind: tab, rows } as Rows,
            page: result.page,
            totalPages: result.totalPages,
          };
        });
        setState("idle");
      } catch {
        setState("error");
      }
    },
    [tab, session, api, profile.id, key],
  );
  useEffect(() => {
    const frame = requestAnimationFrame(() => void load(1));
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [load]);
  const current = data && data.key === key ? data : null;
  const href = (t: Tab) => (t === "questions" ? path : `${path}?tab=${t}`);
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
                {s}
              </li>
            ))}
          </ul>
        ) : (
          <p className="stack card muted">No skills listed yet.</p>
        )
      ) : state === "error" ? (
        <div className="stack card">
          <p>This history could not load.</p>
          <button
            type="button"
            className="btn outline"
            onClick={() => void load(current ? current.page + 1 : 1)}
          >
            Try again
          </button>
        </div>
      ) : !current ? (
        <p role="status" className="muted">
          Loading…
        </p>
      ) : current.rows.rows.length === 0 ? (
        <p className="stack card muted">
          {tab === "questions" ? "No questions yet." : "No answers yet."}
        </p>
      ) : (
        <>
          {current.rows.kind === "questions"
            ? current.rows.rows.map((post) => (
                <article className="stack card" key={post.id}>
                  <small>{post.createdAt ? ago(post.createdAt) : ""}</small>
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
                    {c.createdAt ? "Answered " + ago(c.createdAt) : "Answer"}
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
                </article>
              ))}
          {current.page < current.totalPages && (
            <button
              type="button"
              className="btn outline"
              onClick={() => void load(current.page + 1)}
            >
              Show more
            </button>
          )}
        </>
      )}
    </section>
  );
}

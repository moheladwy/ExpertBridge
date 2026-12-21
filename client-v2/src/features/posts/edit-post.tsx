"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import type { FeedPost } from "@/contracts/post";
import { MemberGate, type Member } from "../member-gate";
import { PostForm } from "./post-form";

type Load =
  | { kind: "loading" }
  | { kind: "ok"; post: FeedPost }
  | { kind: "denied" | "missing" | "error" };

function Editor({ member, postId }: { member: Member; postId: string }) {
  const [state, set] = useState<Load>({ kind: "loading" });
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let live = true;
    import("@/browser/posts")
      .then(({ readPost }) => readPost(member.session, member.origin, postId))
      .then((post) => {
        if (!live) return;
        // Only the author may edit; the API enforces this too.
        set(
          post.author.profileId === member.profileId
            ? { kind: "ok", post }
            : { kind: "denied" },
        );
      })
      .catch(async (error) => {
        const { ApiFailure } = await import("@/browser/api");
        if (!live) return;
        const kind = error instanceof ApiFailure ? error.kind : "unavailable";
        set({
          kind:
            kind === "missing"
              ? "missing"
              : kind === "denied"
                ? "denied"
                : "error",
        });
      });
    return () => {
      live = false;
    };
  }, [member, postId, attempt]);
  const initial = useMemo(
    () =>
      state.kind === "ok"
        ? { title: state.post.title, content: state.post.content }
        : undefined,
    [state],
  );
  if (state.kind === "loading") return <p role="status">Loading your post…</p>;
  if (state.kind === "ok")
    return <PostForm member={member} postId={postId} initial={initial} />;
  const copy = {
    denied: "You can only edit your own posts.",
    missing: "This post no longer exists.",
    error: "We could not load this post.",
  }[state.kind];
  return (
    <section className="stack card">
      <p role="alert" className="alert">
        {copy}
      </p>
      <div className="actions">
        {state.kind === "error" && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              retry((n) => n + 1);
            }}
          >
            Try again
          </button>
        )}
        <Link
          className="btn outline"
          href={state.kind === "missing" ? "/home" : "/posts/" + postId}
        >
          {state.kind === "missing" ? "Back to the community" : "View post"}
        </Link>
      </div>
    </section>
  );
}

export function EditPost({ postId }: { postId: string }) {
  return (
    <MemberGate title="Edit post">
      {(member) => (
        <div className="stack airy">
          <div className="headingline">
            <h1>Edit post</h1>
          </div>
          <Editor member={member} postId={postId} />
        </div>
      )}
    </MemberGate>
  );
}

export function CreatePost() {
  return (
    <MemberGate title="Ask a question">
      {(member) => (
        <div className="stack airy">
          <div className="headingline">
            <h1>Ask a question</h1>
          </div>
          <PostForm member={member} />
        </div>
      )}
    </MemberGate>
  );
}

"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useState,
  type ReactNode,
} from "react";
import { Icon } from "@/design-system/identity";
import { commentError, type MemberComment } from "@/contracts/discussion";
import { applyVote } from "@/contracts/post";
import { withReturn } from "@/contracts/return-to";
import type { Parent } from "@/browser/comments";
import { useAccess } from "./access";

type Scope = {
  parent: Parent;
  self: string;
  view: Map<string, MemberComment> | null;
  patch: (c: MemberComment) => void;
  reload: () => void;
};
const ScopeContext = createContext<Scope | null>(null);

/** Member layer over a server-rendered thread: one authenticated read gives votes and ownership. */
export function CommentScope({
  parent,
  self,
  children,
}: {
  parent: Parent;
  self: string;
  children: ReactNode;
}) {
  const access = useAccess();
  const member = access.kind === "ready" ? access : null;
  const [view, setView] = useState<Map<string, MemberComment> | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!member) return;
    let live = true;
    import("@/browser/comments")
      .then((c) => c.memberComments(member.session, member.origin, parent))
      .then((m) => live && setView(m))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [member, parent.kind, parent.id, attempt]); // eslint-disable-line react-hooks/exhaustive-deps
  const patch = useCallback(
    (c: MemberComment) => setView((now) => new Map(now ?? []).set(c.id, c)),
    [],
  );
  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  return (
    <ScopeContext.Provider
      value={{ parent, self, view: member ? view : null, patch, reload }}
    >
      {children}
    </ScopeContext.Provider>
  );
}

function Editor({
  label,
  initial,
  submit,
  cancel,
  action,
}: {
  label: string;
  initial: string;
  submit: (text: string) => Promise<void>;
  cancel: () => void;
  action: string;
}) {
  const id = useId();
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  return (
    <form
      className="stack snug"
      noValidate
      onSubmit={async (e) => {
        e.preventDefault();
        const problem = commentError(text);
        if (problem) return setMessage(problem);
        setBusy(true);
        setMessage("");
        try {
          await submit(text);
        } catch (error) {
          const { failureCopy, ApiFailure } = await import("@/browser/api");
          setMessage(
            error instanceof ApiFailure
              ? failureCopy[error.kind]
              : failureCopy.unavailable,
          );
          setBusy(false);
        }
      }}
    >
      <div className="field">
        <label htmlFor={id}>{label}</label>
        <textarea
          id={id}
          maxLength={5000}
          dir="auto"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </div>
      <div className="actions">
        <button
          type="submit"
          className="btn"
          disabled={busy}
          aria-busy={busy || undefined}
        >
          {busy ? "Saving…" : action}
        </button>
        <button type="button" className="btn outline" onClick={cancel}>
          Cancel
        </button>
      </div>
      <p role="alert" className={message ? "alert" : undefined}>
        {message}
      </p>
    </form>
  );
}

/** Votes, reply, and owner edit/delete for one comment. Guests see the public net count. */
export function CommentTools({
  id,
  votes,
  root,
}: {
  id: string;
  votes: number;
  root: boolean;
}) {
  const scope = useContext(ScopeContext);
  const access = useAccess();
  const router = useRouter();
  const [mode, setMode] = useState<"idle" | "reply" | "edit" | "delete">(
    "idle",
  );
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const mine = scope?.view?.get(id) ?? null;
  const member = access.kind === "ready" ? access : null;
  if (!scope) return null;
  const net = mine ? mine.upvotes - mine.downvotes : votes;
  const done = () => {
    setMode("idle");
    scope.reload();
    router.refresh();
  };
  const fail = async (error: unknown) => {
    const { failureCopy, ApiFailure } = await import("@/browser/api");
    setNotice(
      error instanceof ApiFailure
        ? failureCopy[error.kind]
        : failureCopy.unavailable,
    );
  };
  if (!member || !mine)
    return (
      <div className="posttool">
        {access.kind === "checking" || member ? (
          <span className="tool" aria-label={`${net} net votes`}>
            <Icon name="arrow-up" />
            {net}
          </span>
        ) : (
          <Link
            className="tool"
            href={withReturn("/login", scope.self + "#comment-" + id)}
            aria-label={`Sign in to vote, ${net} net votes`}
          >
            <Icon name="arrow-up" />
            {net}
          </Link>
        )}
      </div>
    );
  const own = mine.authorId === member.profileId;
  async function vote(direction: "up" | "down") {
    if (!member || !mine || busy) return;
    setBusy(true);
    setNotice("");
    scope!.patch(applyVote(mine, direction));
    try {
      const c = await import("@/browser/comments");
      scope!.patch(
        await c.voteComment(member.session, member.origin, id, direction),
      );
    } catch (error) {
      scope!.patch(mine);
      await fail(error);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="stack snug">
      <div className="posttool">
        <button
          type="button"
          className={mine.vote === "up" ? "tool on" : "tool"}
          aria-pressed={mine.vote === "up"}
          aria-label={`Upvote comment, ${net} net votes`}
          disabled={busy}
          onClick={() => void vote("up")}
        >
          <Icon name="arrow-up" />
          {net}
        </button>
        <button
          type="button"
          className={mine.vote === "down" ? "ico on" : "ico"}
          aria-pressed={mine.vote === "down"}
          aria-label="Downvote comment"
          title="Downvote"
          disabled={busy}
          onClick={() => void vote("down")}
        >
          <Icon name="arrow-down" />
        </button>
        {root && (
          <button
            type="button"
            className="tool"
            onClick={() => setMode("reply")}
          >
            <Icon name="message-square" />
            Reply
          </button>
        )}
        {own && (
          <>
            <button
              type="button"
              className="tool"
              onClick={() => setMode("edit")}
            >
              <Icon name="pencil" />
              Edit
            </button>
            <button
              type="button"
              className="tool eb-danger"
              onClick={() => setMode("delete")}
            >
              <Icon name="trash-2" />
              Delete
            </button>
          </>
        )}
      </div>
      {mode === "reply" && (
        <Editor
          label="Your reply"
          action="Post reply"
          initial=""
          cancel={() => setMode("idle")}
          submit={async (text) => {
            const c = await import("@/browser/comments");
            await c.addComment(
              member.session,
              member.origin,
              scope.parent,
              text,
              id,
            );
            done();
          }}
        />
      )}
      {mode === "edit" && (
        <Editor
          label="Edit comment"
          action="Save comment"
          initial={mine.content}
          cancel={() => setMode("idle")}
          submit={async (text) => {
            const c = await import("@/browser/comments");
            scope.patch(
              await c.editComment(member.session, member.origin, id, text),
            );
            done();
          }}
        />
      )}
      {mode === "delete" && (
        <div className="stack snug" role="group" aria-label="Confirm delete">
          <p>Delete this comment? This cannot be undone.</p>
          <div className="actions">
            <button
              type="button"
              className="btn eb-danger"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const c = await import("@/browser/comments");
                  await c.deleteComment(member.session, member.origin, id);
                  done();
                } catch (error) {
                  await fail(error);
                } finally {
                  setBusy(false);
                }
              }}
            >
              Delete comment
            </button>
            <button
              type="button"
              className="btn outline"
              onClick={() => setMode("idle")}
            >
              Keep comment
            </button>
          </div>
        </div>
      )}
      <p role="alert" className={notice ? "alert" : undefined}>
        {notice}
      </p>
    </div>
  );
}

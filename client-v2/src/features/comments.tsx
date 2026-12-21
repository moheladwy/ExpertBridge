"use client";
import { asyncEvent } from "@/features/async-event";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Icon } from "@/design-system/identity";
import {
  commentError,
  placeComment,
  threadSize,
  type MemberComment,
  type ThreadRow,
} from "@/contracts/discussion";
import { applyVote } from "@/contracts/post";
import { withReturn } from "@/contracts/return-to";
import type { Parent, Written } from "@/browser/comments";
import { useAccess } from "./access";
import type { Member } from "./member-gate";
import { useAttachments } from "./attachments";
import { MediaGallery } from "./posts/post-card";
import { useEntityStore, useViewer } from "./entities";
import { countReplies } from "./posts/mutations";
import { editDraftOf, rebase } from "@/browser/drafts";
import { isCurrent, owned } from "@/browser/session";
import {
  ConfirmDiscard,
  draftNote,
  useDraft,
  useDraftNames,
  useLeaveWarning,
} from "./use-draft";

// Unsent comment text stays in this tab's memory for its owner (see use-draft).
const isTextDraft = editDraftOf<{ text: string }>(["text"]);
const replyDraft = (id: string) => "reply:" + id;
const editDraft = (id: string) => "comment-edit:" + id;

export type ThreadStatus =
  "loading" | "ready" | "failed" | "missing" | "denied";
type View = {
  key: string;
  status: ThreadStatus;
  rows: ThreadRow[] | null;
  member: Map<string, MemberComment>;
  message: string;
};
type Scope = {
  parent: Parent;
  self: string;
  status: ThreadStatus;
  message: string;
  /** Authoritative rows once this viewer's read succeeded; null until then. */
  rows: ThreadRow[] | null;
  member: Map<string, MemberComment>;
  patch: (c: MemberComment) => void;
  write: (w: Written) => void;
  drop: (id: string) => void;
  reload: () => void;
};
const ScopeContext = createContext<Scope | null>(null);
export function useThreadScope() {
  return useContext(ScopeContext);
}

/**
 * One retryable viewer read per thread. Until it succeeds the server-rendered rows show; once
 * it succeeds its rows are authoritative (rows missing from the server render appear), a 404
 * or 403 hides stale rows, and writes are reconciled from their replies even if a re-read fails.
 */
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
  const { session, api } = useViewer();
  const store = useEntityStore();
  const viewer = access.kind === "checking" ? "" : (session?.key ?? "guest");
  const [attempt, setAttempt] = useState(0);
  const { kind: parentKind, id: parentId } = parent;
  const key = `${viewer}|${parentKind}|${parentId}`;
  const [view, setView] = useState<View | null>(null);
  const latest = useRef<View | null>(null);
  useEffect(() => {
    latest.current = view;
  });
  useEffect(() => {
    if (!viewer) return;
    let live = true;
    import("@/browser/comments")
      .then((c) =>
        c.readThread(session, api, { kind: parentKind, id: parentId }),
      )
      .then(({ rows, member }) => {
        if (live) setView({ key, status: "ready", rows, member, message: "" });
      })
      .catch(async (error: unknown) => {
        const { ApiFailure } = await import("@/browser/api");
        const { describeFailure } = await import("@/browser/failures");
        if (!live) return;
        const kind = error instanceof ApiFailure ? error.kind : "unavailable";
        setView((now) => ({
          key,
          status: kind === "missing" || kind === "denied" ? kind : "failed",
          // A failed re-read keeps rows this viewer already proved and reconciled.
          rows:
            now?.key === key && kind !== "missing" && kind !== "denied"
              ? now.rows
              : null,
          member: now?.key === key ? now.member : new Map(),
          message: describeFailure(error),
        }));
      });
    return () => {
      live = false;
    };
  }, [viewer, key, attempt, session, api, parentKind, parentId]);
  const current = view?.key === key ? view : null;
  const patch = useCallback(
    (c: MemberComment) => {
      setView((now) =>
        now?.key === key
          ? { ...now, member: new Map(now.member).set(c.id, c) }
          : now,
      );
    },
    [key],
  );
  const write = useCallback(
    (w: Written) => {
      const now = latest.current;
      const known =
        now?.key === key &&
        (now.rows?.some(
          (r) =>
            r.id === w.member.id || r.replies.some((c) => c.id === w.member.id),
        ) ??
          false);
      // Keep list counts in step: the feed shows the same number on Back.
      if (!known) countReplies(store, parentKind, parentId, 1);
      setView((v) =>
        v?.key === key
          ? {
              ...v,
              rows: v.rows ? placeComment(v.rows, w.row, w.parentId) : v.rows,
              member: new Map(v.member).set(w.member.id, w.member),
            }
          : v,
      );
    },
    [key, store, parentKind, parentId],
  );
  const drop = useCallback(
    (id: string) => {
      const now = latest.current;
      const prune = (rows: ThreadRow[]) =>
        rows
          .filter((r) => r.id !== id)
          .map((r) => ({
            ...r,
            replies: r.replies.filter((c) => c.id !== id),
          }));
      if (now?.key === key && now.rows)
        countReplies(
          store,
          parentKind,
          parentId,
          threadSize(prune(now.rows)) - threadSize(now.rows),
        );
      else countReplies(store, parentKind, parentId, -1);
      setView((v) =>
        v?.key === key && v.rows ? { ...v, rows: prune(v.rows) } : v,
      );
    },
    [key, store, parentKind, parentId],
  );
  const reload = useCallback(() => {
    setAttempt((n) => n + 1);
  }, []);
  const value = useMemo<Scope>(
    () => ({
      parent,
      self,
      status: current?.status ?? "loading",
      message: current?.message ?? "",
      rows: current?.rows ?? null,
      member: current?.member ?? new Map(),
      patch,
      write,
      drop,
      reload,
    }),
    [parent, self, current, patch, write, drop, reload],
  );
  return (
    <ScopeContext.Provider value={value}>{children}</ScopeContext.Provider>
  );
}

function Editor({
  label,
  initial,
  draftName,
  submit,
  cancel,
  action,
}: {
  label: string;
  initial: string;
  /** Unsent text is kept in this tab's memory for the owner (J16). */
  draftName: string;
  submit: (text: string) => Promise<void>;
  cancel: () => void;
  action: string;
}) {
  const id = useId();
  const draft = useDraft({ name: draftName, validate: isTextDraft });
  const [text, setText] = useState(() =>
    draft.restored
      ? rebase(draft.restored, { text: initial }).form.text
      : initial,
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [confirm, setConfirm] = useState(false);
  const dirty = text !== initial;
  useLeaveWarning(dirty, draft.status);
  return (
    <form
      className="stack snug"
      noValidate
      onSubmit={asyncEvent(async (e) => {
        e.preventDefault();
        const problem = commentError(text);
        if (problem) {
          setMessage(problem);
          return;
        }
        setBusy(true);
        setMessage("");
        try {
          await submit(text);
          draft.discard();
        } catch (error) {
          const { describeFailure } = await import("@/browser/failures");
          setMessage(describeFailure(error));
          setBusy(false);
        }
      })}
    >
      <div className="field">
        <label htmlFor={id}>{label}</label>
        <textarea
          id={id}
          maxLength={5000}
          dir="auto"
          value={text}
          aria-invalid={message ? true : undefined}
          onChange={(e) => {
            const next = e.target.value;
            setText(next);
            if (next === initial) draft.discard();
            else draft.save({ base: { text: initial }, form: { text: next } });
          }}
        />
      </div>
      {confirm ? (
        <ConfirmDiscard
          onKeep={() => {
            setConfirm(false);
          }}
          onDiscard={() => {
            draft.discard();
            cancel();
          }}
        />
      ) : (
        <div className="actions">
          <button
            type="submit"
            className="btn"
            disabled={busy}
            aria-busy={busy || undefined}
          >
            {busy ? "Saving…" : action}
          </button>
          <button
            type="button"
            className="btn outline"
            onClick={() => {
              if (dirty) setConfirm(true);
              else cancel();
            }}
          >
            Cancel
          </button>
        </div>
      )}
      {draft.status === "failed" && !message && (
        <p className="alert" role="status">
          {draftNote(draft.status, false)}
        </p>
      )}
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
  const pendingDraft = useDraftNames(
    [replyDraft(id), editDraft(id)],
    isTextDraft,
  );
  const [mode, setMode] = useState<"idle" | "reply" | "edit" | "delete">(() =>
    pendingDraft === replyDraft(id)
      ? "reply"
      : pendingDraft === editDraft(id)
        ? "edit"
        : "idle",
  );
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const mine = scope?.member.get(id) ?? null;
  const member = access.kind === "ready" ? access : null;
  if (!scope) return null;
  const gallery = mine?.media.length ? (
    <MediaGallery media={mine.media} />
  ) : null;
  const net = mine ? mine.upvotes - mine.downvotes : votes;
  // The reply already reconciled the thread; the re-read and server render only catch up.
  const settled = () => {
    setMode("idle");
    scope.reload();
    router.refresh();
  };
  const fail = async (error: unknown) => {
    const { describeFailure } = await import("@/browser/failures");
    setNotice(describeFailure(error));
  };
  if (!member || !mine)
    return (
      <>
        {gallery}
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
      </>
    );
  const own = mine.authorId === member.profileId;
  async function vote(direction: "up" | "down") {
    if (!scope || !member || !mine || busy) return;
    setBusy(true);
    setNotice("");
    scope.patch(applyVote(mine, direction));
    try {
      const c = await import("@/browser/comments");
      scope.patch(
        await c.voteComment(member.session, member.origin, id, direction),
      );
    } catch (error) {
      scope.patch(mine);
      await fail(error);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="stack snug">
      {gallery}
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
            onClick={() => {
              setMode("reply");
            }}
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
              onClick={() => {
                setMode("edit");
              }}
            >
              <Icon name="pencil" />
              Edit
            </button>
            <button
              type="button"
              className="tool eb-danger"
              onClick={() => {
                setMode("delete");
              }}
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
          draftName={replyDraft(id)}
          cancel={() => {
            setMode("idle");
          }}
          submit={async (text) => {
            const session = member.session;
            const c = await owned(session, import("@/browser/comments"));
            scope.write(
              await owned(
                session,
                c.addComment(session, member.origin, scope.parent, text, id),
              ),
            );
            settled();
          }}
        />
      )}
      {mode === "edit" && (
        <Editor
          label="Edit comment"
          action="Save comment"
          initial={mine.content}
          draftName={editDraft(id)}
          cancel={() => {
            setMode("idle");
          }}
          submit={async (text) => {
            const session = member.session;
            const c = await owned(session, import("@/browser/comments"));
            scope.write(
              await owned(
                session,
                c.editComment(session, member.origin, id, text),
              ),
            );
            settled();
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
              onClick={asyncEvent(async () => {
                setBusy(true);
                try {
                  const c = await import("@/browser/comments");
                  await c.deleteComment(member.session, member.origin, id);
                  scope.drop(id);
                  settled();
                } catch (error) {
                  await fail(error);
                } finally {
                  setBusy(false);
                }
              })}
            >
              Delete comment
            </button>
            <button
              type="button"
              className="btn outline"
              onClick={() => {
                setMode("idle");
              }}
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
type Copy = {
  signIn: string;
  anchor: string;
  label: string;
  action: string;
  empty: string;
};
export const replyCopy: Copy = {
  signIn: "Sign in to reply",
  anchor: "#replies",
  label: "Your reply",
  action: "Post reply",
  empty: "Write a reply first.",
};
export const questionCopy: Copy = {
  signIn: "Sign in to ask a question",
  anchor: "#questions",
  label: "Add a comment",
  action: "Send comment",
  empty: "Write a comment first.",
};

/** Top-level comment form for posts (replies) and job postings (questions), with optional media. */
export function CommentForm({
  parent,
  self,
  copy,
}: {
  parent: Parent;
  self: string;
  copy: Copy;
}) {
  const access = useAccess();
  if (access.kind !== "ready")
    return access.kind === "checking" ? null : (
      <p>
        <Link
          className="action"
          href={withReturn("/login", self + copy.anchor)}
        >
          {copy.signIn}
        </Link>
      </p>
    );
  return <MemberCommentForm member={access} parent={parent} copy={copy} />;
}

function MemberCommentForm({
  member,
  parent,
  copy,
}: {
  member: Member;
  parent: Parent;
  copy: Copy;
}) {
  const router = useRouter();
  const scope = useContext(ScopeContext);
  const field = useId();
  const files = useAttachments(member);
  const draft = useDraft({
    name: `comment:${parent.kind}:${parent.id}`,
    validate: isTextDraft,
  });
  const [text, setText] = useState(() => draft.restored?.form.text ?? "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useLeaveWarning(Boolean(text.trim()), draft.status);
  return (
    <form
      className="stack"
      noValidate
      onSubmit={asyncEvent(async (e) => {
        e.preventDefault();
        if (!text.trim()) {
          setMessage(copy.empty);
          return;
        }
        const problem = commentError(text);
        if (problem) {
          setMessage(problem);
          return;
        }
        if (files.blocked) {
          setMessage(files.blocked);
          return;
        }
        const session = member.session;
        setBusy(true);
        setMessage("");
        try {
          // Each step settles only for the session that sent it (K1).
          const c = await owned(session, import("@/browser/comments"));
          const saved = await owned(
            session,
            c.addComment(
              session,
              member.origin,
              parent,
              text,
              null,
              undefined,
              files.media(),
            ),
          );
          // Shown from the reply at once; a failed re-read cannot hide a comment that exists.
          scope?.write(saved);
          setText("");
          draft.discard();
          files.reset();
          scope?.reload();
          router.refresh();
        } catch (error) {
          if (!isCurrent(session)) return;
          const { describeFailure } = await import("@/browser/failures");
          setMessage(describeFailure(error));
        } finally {
          setBusy(false);
        }
      })}
    >
      <div className="field">
        <label htmlFor={field}>{copy.label}</label>
        <textarea
          id={field}
          name="message"
          maxLength={5000}
          dir="auto"
          value={text}
          onChange={(e) => {
            const next = e.target.value;
            setText(next);
            if (!next) draft.discard();
            else draft.save({ base: { text: "" }, form: { text: next } });
          }}
        />
      </div>
      {files.ui}
      <button
        className="btn"
        type="submit"
        disabled={busy}
        aria-busy={busy || undefined}
      >
        {busy ? "Sending…" : copy.action}
      </button>
      <p role="alert" className={message ? "alert" : undefined}>
        {message}
      </p>
    </form>
  );
}

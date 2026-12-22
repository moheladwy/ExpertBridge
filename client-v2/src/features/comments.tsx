"use client";
import { asyncEvent } from "@/features/async-event";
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
import { SignInHere } from "./return-here";
import type { Parent, Written } from "@/browser/comments";
import { useAccess } from "./access";
import type { Member } from "./member-gate";
import { useAttachments } from "./attachments";
import { MediaGallery } from "./posts/post-card";
import { useEntityStore, useViewer } from "./entities";
import { countReplies } from "./posts/mutations";
import { editDraftOf, rebase } from "@/browser/drafts";
import { isCurrent, owned } from "@/browser/session";
import { observeVerdict } from "@/browser/visibility";
import {
  ConfirmDiscard,
  draftNote,
  useDraft,
  useDraftNames,
  useHeld,
  useLeaveWarning,
} from "./use-draft";
import type { KeptAttachment } from "./attachments-batch";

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
  /** Merge the given fields into this viewer's copy of one comment; other fields are kept. */
  patch: (id: string, fields: Partial<MemberComment>) => void;
  write: (w: Written) => void;
  drop: (id: string) => void;
  reload: () => void;
};
const ScopeContext = createContext<Scope | null>(null);
export function useThreadScope() {
  return useContext(ScopeContext);
}

/** Local writes, deletions and votes that no read started after them has answered yet. */
type Local = {
  key: string;
  writes: Map<string, { written: Written; at: number }>;
  drops: Map<string, number>;
  votes: Map<string, { fields: Partial<MemberComment>; at: number }>;
};
const fresh = (key: string): Local => ({
  key,
  writes: new Map(),
  drops: new Map(),
  votes: new Map(),
});
/**
 * A write's answer for a comment this viewer already has: only what the write is about (its
 * text and media) is taken, so a vote confirmed meanwhile is kept; a new comment is taken whole.
 */
const merged = (known: MemberComment | undefined, w: MemberComment) =>
  known ? { ...known, content: w.content, media: w.media } : w;
const prune = (rows: ThreadRow[], id: string) =>
  rows
    .filter((r) => r.id !== id)
    .map((r) => ({ ...r, replies: r.replies.filter((c) => c.id !== id) }));
const holds = (rows: ThreadRow[], id: string) =>
  rows.some((r) => r.id === id || r.replies.some((c) => c.id === id));

/**
 * One retryable viewer read per thread. Until it succeeds the server-rendered rows show; once
 * it succeeds its rows are authoritative (rows missing from the server render appear), a 404
 * or 403 hides stale rows, and writes are reconciled from their replies even if a re-read fails.
 * A write or deletion made before any read succeeded applies to the server-rendered rows, and a
 * read requested before it can neither hide that write nor bring the deleted row back.
 */
export function CommentScope({
  parent,
  self,
  served = null,
  children,
}: {
  parent: Parent;
  self: string;
  /** The server-rendered rows, or null when the server could not read the thread. */
  served?: ThreadRow[] | null;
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
  // Request order of reads, writes and deletions in this scope.
  const order = useRef(0);
  const local = useRef<Local>(fresh(""));
  const pending = useCallback(() => {
    if (local.current.key !== key) local.current = fresh(key);
    return local.current;
  }, [key]);
  useEffect(() => {
    if (!viewer) return;
    let live = true;
    const started = ++order.current;
    import("@/browser/comments")
      .then((c) =>
        c.readThread(session, api, { kind: parentKind, id: parentId }),
      )
      .then(({ rows, member }) => {
        if (!live) return;
        // The server answered for every change made before this read; later ones stay applied.
        const mine = pending();
        let shown = rows;
        const members = new Map(member);
        for (const [id, at] of mine.drops)
          if (at < started) mine.drops.delete(id);
          else shown = prune(shown, id);
        for (const [id, { written, at }] of mine.writes)
          if (at < started) mine.writes.delete(id);
          else {
            shown = placeComment(shown, written.row, written.parentId);
            members.set(id, merged(members.get(id), written.member));
          }
        // A vote made or confirmed after this read was requested is newer than its answer.
        for (const [id, { fields, at }] of mine.votes) {
          const known = members.get(id);
          if (at < started) mine.votes.delete(id);
          else if (known) members.set(id, { ...known, ...fields });
        }
        setView({
          key,
          status: "ready",
          rows: shown,
          member: members,
          message: "",
        });
      })
      .catch(async (error: unknown) => {
        const { ApiFailure } = await import("@/browser/api");
        const { describeFailure } = await import("@/browser/failures");
        if (!live) return;
        const kind = error instanceof ApiFailure ? error.kind : "unavailable";
        // The thread read is the API's public-visibility read: its 404 or 403 is newer than the
        // server's proof (#413 L2). Recorded before this scope's own state, so the document's
        // gate (features/visibility ProofGate) replaces the whole document, title and metadata
        // in the first commit that knows of it; the denial never renders inside the document.
        if (kind === "missing" || kind === "denied")
          observeVerdict(parentKind, parentId, kind);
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
  }, [viewer, key, attempt, session, api, parentKind, parentId, pending]);
  const current = view?.key === key ? view : null;
  const patch = useCallback(
    (id: string, fields: Partial<MemberComment>) => {
      // Remembered with its request order, so an older re-read cannot undo it (L3).
      const mine = pending();
      mine.votes.set(id, {
        fields: { ...mine.votes.get(id)?.fields, ...fields },
        at: ++order.current,
      });
      setView((now) => {
        const known = now?.key === key ? now.member.get(id) : undefined;
        return now && known
          ? {
              ...now,
              member: new Map(now.member).set(id, { ...known, ...fields }),
            }
          : now;
      });
    },
    [key, pending],
  );
  // The rows a local change applies to: this viewer's, else the server-rendered ones.
  const shownRows = useCallback(
    (v: View | null) => (v?.key === key && v.rows ? v.rows : served),
    [key, served],
  );
  const write = useCallback(
    (w: Written) => {
      const base = shownRows(latest.current);
      // Keep list counts in step: the feed shows the same number on Back. An edit of a
      // comment already shown is not a new one.
      if (!(base && holds(base, w.member.id)))
        countReplies(store, parentKind, parentId, 1);
      const mine = pending();
      mine.drops.delete(w.member.id);
      mine.writes.set(w.member.id, { written: w, at: ++order.current });
      setView((v) => {
        const now: View =
          v?.key === key
            ? v
            : {
                key,
                status: "loading",
                rows: null,
                member: new Map(),
                message: "",
              };
        return {
          ...now,
          rows: placeComment(shownRows(now) ?? [], w.row, w.parentId),
          member: new Map(now.member).set(
            w.member.id,
            merged(now.member.get(w.member.id), w.member),
          ),
        };
      });
    },
    [key, store, parentKind, parentId, pending, shownRows],
  );
  const drop = useCallback(
    (id: string) => {
      const base = shownRows(latest.current);
      countReplies(
        store,
        parentKind,
        parentId,
        base ? threadSize(prune(base, id)) - threadSize(base) : -1,
      );
      const mine = pending();
      mine.writes.delete(id);
      mine.drops.set(id, ++order.current);
      setView((v) => {
        const rows = shownRows(v);
        if (!rows) return v;
        const now: View =
          v?.key === key
            ? v
            : {
                key,
                status: "loading",
                rows: null,
                member: new Map(),
                message: "",
              };
        return { ...now, rows: prune(rows, id) };
      });
    },
    [key, store, parentKind, parentId, pending, shownRows],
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
  onBusy,
}: {
  label: string;
  initial: string;
  /** Unsent text is kept in this tab's memory for the owner (J16). */
  draftName: string;
  submit: (text: string) => Promise<void>;
  cancel: () => void;
  action: string;
  /** Told when a submit starts and when a failed one ends, to freeze conflicting actions. */
  onBusy: (busy: boolean) => void;
}) {
  const id = useId();
  const draft = useDraft({ name: draftName, validate: isTextDraft });
  const [text, setText] = useState(() =>
    draft.restored
      ? rebase(draft.restored, { text: initial }).form.text
      : initial,
  );
  const [busy, setBusy] = useState(false);
  // While a save is in flight the text and cancel are frozen: what is shown is what is being
  // sent, so its success never discards newer text (L5).
  const sending = useRef(false);
  const [message, setMessage] = useState("");
  const [confirm, setConfirm] = useState(false);
  const dirty = text !== initial;
  useLeaveWarning(dirty, draft.status);
  async function save() {
    if (sending.current) return;
    const problem = commentError(text);
    if (problem) {
      setMessage(problem);
      return;
    }
    sending.current = true;
    setBusy(true);
    onBusy(true);
    setMessage("");
    try {
      await submit(text);
      draft.discard();
    } catch (error) {
      const { describeFailure } = await import("@/browser/failures");
      setMessage(describeFailure(error));
      sending.current = false;
      setBusy(false);
      onBusy(false);
    }
  }
  return (
    <form
      className="stack snug"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        save().catch(reportError);
      }}
    >
      <div className="field">
        <label htmlFor={id}>{label}</label>
        <textarea
          id={id}
          maxLength={5000}
          dir="auto"
          value={text}
          readOnly={busy}
          aria-invalid={message ? true : undefined}
          onChange={(e) => {
            if (sending.current) return;
            const next = e.target.value;
            setText(next);
            if (next === initial) draft.discard();
            else draft.save({ base: { text: initial }, form: { text: next } });
          }}
        />
      </div>
      {confirm ? (
        <ConfirmDiscard
          busy={busy}
          onKeep={() => {
            setConfirm(false);
          }}
          onDiscard={() => {
            if (sending.current) return;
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
            disabled={busy}
            onClick={() => {
              if (sending.current) return;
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
  // A reply or edit is being saved: switching to another action would unmount its editor
  // mid-flight, so the other actions wait for it (L5).
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const mine = scope?.member.get(id) ?? null;
  const member = access.kind === "ready" ? access : null;
  if (!scope) return null;
  const gallery = mine?.media.length ? (
    <MediaGallery media={mine.media} />
  ) : null;
  const net = mine ? mine.upvotes - mine.downvotes : votes;
  const switching = saving || (mode === "delete" && busy);
  // The reply already reconciled the thread; the re-read and server render only catch up.
  const settled = () => {
    setSaving(false);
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
            <SignInHere
              className="tool"
              self={scope.self}
              fragment={`#comment-${id}`}
              aria-label={`Sign in to vote, ${net} net votes`}
            >
              <Icon name="arrow-up" />
              {net}
            </SignInHere>
          )}
        </div>
      </>
    );
  const own = mine.authorId === member.profileId;
  async function vote(direction: "up" | "down") {
    if (!scope || !member || !mine || busy) return;
    setBusy(true);
    setNotice("");
    // Only the vote is written, kept and rolled back: an edit of this comment saved while the
    // vote was in flight is never replaced by the vote's older copy of the text (L3).
    const votes = (c: MemberComment) => ({
      upvotes: c.upvotes,
      downvotes: c.downvotes,
      vote: c.vote,
    });
    scope.patch(id, votes(applyVote(mine, direction)));
    try {
      const c = await import("@/browser/comments");
      scope.patch(
        id,
        votes(
          await c.voteComment(member.session, member.origin, id, direction),
        ),
      );
    } catch (error) {
      scope.patch(id, votes(mine));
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
            disabled={switching}
            onClick={() => {
              if (!switching) setMode("reply");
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
              disabled={switching}
              onClick={() => {
                if (!switching) setMode("edit");
              }}
            >
              <Icon name="pencil" />
              Edit
            </button>
            <button
              type="button"
              className="tool eb-danger"
              disabled={switching}
              onClick={() => {
                if (!switching) setMode("delete");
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
          onBusy={setSaving}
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
          onBusy={setSaving}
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
              disabled={busy}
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
  anchor: `#${string}`;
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
        <SignInHere className="action" self={self} fragment={copy.anchor}>
          {copy.signIn}
        </SignInHere>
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
  const name = `comment:${parent.kind}:${parent.id}`;
  const draft = useDraft({ name, validate: isTextDraft });
  const [text, setText] = useState(() => draft.restored?.form.text ?? "");
  const [busy, setBusy] = useState(false);
  // While a comment is being sent its text and files are frozen, so its success (which
  // clears the composer) never discards anything typed or attached after it was sent (L5).
  const sending = useRef(false);
  const files = useAttachments(member, {
    held: useHeld<KeptAttachment[]>(name + ":media"),
    frozen: busy,
  });
  const [message, setMessage] = useState("");
  useLeaveWarning(Boolean(text.trim()), draft.status, files.unsent > 0);
  async function send() {
    if (sending.current) return;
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
    sending.current = true;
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
      sending.current = false;
      setBusy(false);
    }
  }
  return (
    <form
      className="stack"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        send().catch(reportError);
      }}
    >
      <div className="field">
        <label htmlFor={field}>{copy.label}</label>
        <textarea
          id={field}
          name="message"
          maxLength={5000}
          dir="auto"
          value={text}
          readOnly={busy}
          onChange={(e) => {
            if (sending.current) return;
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

"use client";
import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Icon } from "@/design-system/identity";
import {
  orderThread,
  rootOf,
  threadOrders,
  threadSize,
  type ThreadComment,
  type ThreadOrder,
  type ThreadRow,
} from "@/contracts/discussion";
import { CommentTools, useThreadScope } from "../comments";
import { Byline } from "./post-card";

const anchor = /^#comment-([0-9a-fA-F-]{36})$/;
function onHash(notify: () => void) {
  window.addEventListener("hashchange", notify);
  return () => {
    window.removeEventListener("hashchange", notify);
  };
}
const hash = () => location.hash;
const noHash = () => "";

function CopyLink({ id }: { id: string }) {
  const scope = useThreadScope();
  const [state, set] = useState<"" | "copied" | "manual">("");
  const [url, setUrl] = useState("");
  return (
    <span className="eb-share">
      <button
        type="button"
        className="tool"
        onClick={() => {
          const link = new URL(
            (scope?.self ?? location.pathname) + "#comment-" + id,
            location.origin,
          ).href;
          setUrl(link);
          navigator.clipboard.writeText(link).then(
            () => {
              set("copied");
            },
            () => {
              set("manual");
            },
          );
        }}
      >
        <Icon name="link-2" />
        Copy link
      </button>
      <span role="status" className="small">
        {state === "copied" ? (
          "Link copied"
        ) : state === "manual" ? (
          <label>
            Copy this link
            <input
              readOnly
              value={url}
              onFocus={(e) => {
                e.target.select();
              }}
            />
          </label>
        ) : null}
      </span>
    </span>
  );
}

function Comment({
  comment,
  root,
  children,
}: {
  comment: ThreadComment;
  root: boolean;
  children?: ReactNode;
}) {
  return (
    <article
      className={root ? "stack snug divide" : "stack snug eb-nested"}
      id={comment.id ? "comment-" + comment.id : undefined}
      tabIndex={comment.id ? -1 : undefined}
      aria-label={`Comment by ${comment.by}`}
    >
      <Byline post={comment} />
      <p className="eb-prose" dir="auto">
        {comment.content}
      </p>
      {comment.id && (
        <>
          <CommentTools id={comment.id} votes={comment.votes} root={root} />
          <div className="posttool">
            <CopyLink id={comment.id} />
          </div>
        </>
      )}
      {children}
    </article>
  );
}

function Root({
  row,
  open,
  toggle,
}: {
  row: ThreadRow;
  open: boolean;
  toggle: () => void;
}) {
  const id = useId();
  const n = row.replies.length;
  return (
    <Comment comment={row} root>
      {n > 0 && (
        <>
          <button
            type="button"
            className="tool"
            aria-expanded={open}
            aria-controls={id}
            onClick={toggle}
          >
            <Icon name={open ? "chevron-down" : "chevron-right"} />
            {open
              ? `Hide ${n} ${n === 1 ? "reply" : "replies"}`
              : `Show ${n} ${n === 1 ? "reply" : "replies"}`}
          </button>
          <div
            id={id}
            role="group"
            aria-label={`Replies to ${row.by}`}
            hidden={!open}
            className="stack snug"
          >
            {row.replies.map((child, j) => (
              <Comment key={child.id ?? j} comment={child} root={false} />
            ))}
          </div>
        </>
      )}
    </Comment>
  );
}

/**
 * The discussion on a post or job: sortable roots, collapsible replies, author and time per
 * comment, copyable permalinks, and fragment targets revealed even inside collapsed replies.
 * Server rows render first (and without JavaScript); a successful viewer read replaces them.
 */
export function Thread({
  rows: served,
  empty,
  retry,
  noun = "Replies",
}: {
  rows: ThreadRow[] | null;
  empty: string;
  retry: string;
  noun?: "Replies" | "Questions";
}) {
  const scope = useThreadScope();
  // The scope's rows once this viewer's read or a local write produced them.
  const rows = scope?.rows ?? (scope?.status === "ready" ? [] : served);
  const [order, setOrder] = useState<ThreadOrder>("oldest");
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const fragment = anchor.exec(useSyncExternalStore(onHash, hash, noHash));
  const target = fragment ? fragment[1] : null;
  // A fragment target inside collapsed replies is revealed until its thread is toggled again.
  // Each visit to a fragment starts afresh: leaving it (another fragment, or none) forgets
  // that it was collapsed and focused, so returning to it reveals and focuses it again.
  const [kept, setKept] = useState<string | null>(null);
  const [visit, setVisit] = useState(target);
  if (visit !== target) {
    setVisit(target);
    setKept(null);
  }
  const reveal =
    target && rows && kept !== target ? rootOf(rows, target) : null;
  const focused = useRef<string | null>(null);
  useEffect(() => {
    if (focused.current !== target) focused.current = null;
    if (!target || focused.current === target) return;
    const node = document.getElementById("comment-" + target);
    if (!node) return;
    focused.current = target;
    node.scrollIntoView({ block: "start" });
    node.focus({ preventScroll: true });
  });
  if (scope?.status === "missing" || scope?.status === "denied")
    return (
      <p role="status">
        {scope.status === "missing"
          ? "This discussion is no longer available."
          : "You can no longer view this discussion."}
      </p>
    );
  if (!rows)
    return (
      <p>
        {noun} are unavailable.{" "}
        <a className="action" href={retry}>
          Try again
        </a>
      </p>
    );
  const shown = orderThread(rows, order);
  return (
    <>
      {scope?.status === "failed" && (
        <div className="stack snug">
          <p role="status" className="small muted">
            {scope.rows
              ? "Showing what you already loaded. "
              : "Votes and your own comment tools could not load. "}
            {scope.message}
          </p>
          <button type="button" className="btn outline" onClick={scope.reload}>
            Try again
          </button>
        </div>
      )}
      {rows.length > 1 && (
        <div
          className="tabs"
          role="group"
          aria-label={noun === "Replies" ? "Sort replies" : "Sort questions"}
        >
          {threadOrders.map((o) => (
            <button
              key={o.value}
              type="button"
              className={o.value === order ? "tab selected" : "tab"}
              aria-pressed={o.value === order}
              onClick={() => {
                setOrder(o.value);
              }}
            >
              {o.label}
            </button>
          ))}
        </div>
      )}
      {threadSize(rows) === 0 ? (
        <p className="muted">{empty}</p>
      ) : (
        shown.map((row, i) => (
          <Root
            key={row.id ?? i}
            row={row}
            open={!row.id || !closed.has(row.id) || reveal === row.id}
            toggle={() => {
              const id = row.id;
              if (!id) return;
              if (reveal === id && target) {
                setKept(target);
                setClosed((now) => new Set(now).add(id));
                return;
              }
              setClosed((now) => {
                const next = new Set(now);
                if (next.has(id)) next.delete(id);
                else next.add(id);
                return next;
              });
            }}
          />
        ))
      )}
    </>
  );
}

"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Icon } from "@/design-system/identity";
import type { Notice } from "@/browser/inbox";
import { MemberGate, type Member } from "./member-gate";
import { ago } from "./posts/post-card";
import { ExactTime } from "./exact-time";

type Phase = "joining" | "live" | "offline";

function Inbox({ member }: { member: Member }) {
  const [rows, setRows] = useState<Notice[]>([]);
  const [phase, setPhase] = useState<Phase>("joining");
  const [attempt, retry] = useState(0);
  // Reads confirmed here survive a reconnect until the server list reflects them.
  const [read, setRead] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState("");
  useEffect(() => {
    let stop: (() => void) | undefined;
    let live = true;
    import("@/browser/inbox")
      .then(({ observeInbox }) => {
        if (!live) return;
        stop = observeInbox(
          member.session,
          member.origin,
          member.profileId,
          (next, p) => {
            setRows(next);
            setPhase(p);
          },
        );
      })
      .catch(() => {
        if (live) setPhase("offline");
      });
    return () => {
      live = false;
      stop?.();
    };
  }, [member, attempt]);
  const shown = rows
    .map((n) => (read.has(n.id) ? { ...n, isRead: true } : n))
    .sort(
      (a, b) =>
        (b.createdAt ? Date.parse(b.createdAt) : 0) -
        (a.createdAt ? Date.parse(a.createdAt) : 0),
    );
  const unread = shown.filter((n) => !n.isRead).length;
  async function mark(ids: string[] | "all") {
    setMessage("");
    try {
      const api = await import("@/browser/notifications");
      if (ids === "all") await api.markAllRead(member.session, member.origin);
      else
        for (const id of ids)
          await api.markRead(member.session, member.origin, id);
      setRead(
        (now) =>
          new Set([...now, ...(ids === "all" ? shown.map((n) => n.id) : ids)]),
      );
    } catch (error) {
      const { failureCopy, ApiFailure } = await import("@/browser/api");
      setMessage(
        error instanceof ApiFailure
          ? failureCopy[error.kind]
          : failureCopy.unavailable,
      );
    }
  }
  return (
    <div className="layout">
      <div className="stack airy">
        <div className="headingline">
          <h1>Notifications</h1>
          {unread > 0 && (
            <button
              type="button"
              className="btn outline"
              onClick={() => void mark("all")}
            >
              Mark all as read
            </button>
          )}
        </div>
        <p
          role="status"
          aria-live="polite"
          className={phase === "offline" ? "alert" : "muted"}
        >
          {phase === "joining"
            ? "Connecting to live updates…"
            : phase === "offline"
              ? "Live updates are offline."
              : unread
                ? `${unread} unread`
                : "You’re all caught up."}
        </p>
        {phase === "offline" && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              retry((n) => n + 1);
            }}
          >
            Reconnect
          </button>
        )}
        <p role="alert" className={message ? "alert" : undefined}>
          {message}
        </p>
        {phase === "live" && shown.length === 0 && (
          <p className="stack card muted">No notifications yet.</p>
        )}
        <ul className="stack eb-notices" aria-label="Notifications">
          {shown.map((n) => (
            <li
              key={n.id}
              className={n.isRead ? "stack card" : "stack card eb-unread"}
            >
              <div className="between">
                <span className="small muted">
                  {!n.isRead && <span className="eb-dot" aria-hidden="true" />}
                  {n.isRead ? "Read" : "Unread"}
                  {n.createdAt && (
                    <>
                      {" · "}
                      <ExactTime iso={n.createdAt} label={ago} />
                    </>
                  )}
                </span>
                {!n.isRead && (
                  <button
                    type="button"
                    className="tool"
                    onClick={() => void mark([n.id])}
                  >
                    <Icon name="check" />
                    Mark as read
                  </button>
                )}
              </div>
              {n.href ? (
                <Link
                  className="topic"
                  href={n.href}
                  onClick={() => !n.isRead && void mark([n.id])}
                  dir="auto"
                >
                  {n.message}
                </Link>
              ) : (
                <p dir="auto">{n.message}</p>
              )}
            </li>
          ))}
        </ul>
      </div>
      <aside className="stack airy">
        <section className="stack card">
          <h2 className="eb-h3">Stay in the loop</h2>
          <p className="muted">
            Replies, votes, offers and project updates arrive here as they
            happen.
          </p>
        </section>
      </aside>
    </div>
  );
}

export function Notifications() {
  return (
    <MemberGate title="Notifications">
      {(member) => <Inbox member={member} />}
    </MemberGate>
  );
}

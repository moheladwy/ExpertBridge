"use client";
import Link from "next/link";
import { useState } from "react";
import { Icon } from "@/design-system/identity";
import { MemberGate, type Member } from "./member-gate";
import { useInbox } from "./inbox-state";
import { ago } from "./posts/post-card";
import { ExactTime } from "./exact-time";

function Inbox({ member }: { member: Member }) {
  // REST owns the list; the hub only adds pushes. The store is shared with the header badge.
  const { inbox, view } = useInbox(member);
  const [message, setMessage] = useState("");
  const shown = view.rows;
  const unread = view.unread;
  async function mark(ids: string[] | "all") {
    setMessage("");
    try {
      if (!inbox) throw Error("Inbox unavailable");
      await inbox.read(ids);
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
        <p role="status" aria-live="polite" className="muted">
          {view.history === "loading"
            ? "Loading notifications…"
            : view.history === "denied"
              ? "Notifications are unavailable for this account."
              : view.history === "failed"
                ? "Notifications could not load."
                : unread
                  ? `${unread} unread`
                  : "You’re all caught up."}
        </p>
        {(view.history === "failed" || view.history === "denied") && (
          <button
            type="button"
            className="btn"
            onClick={() => void inbox?.retry()}
          >
            {view.history === "denied" ? "Check again" : "Try again"}
          </button>
        )}
        {view.history === "ready" && view.live === "connecting" && (
          <p className="small muted">Connecting to live updates…</p>
        )}
        {view.history !== "denied" && view.live === "offline" && (
          <div className="stack snug">
            <p className="small muted">
              Live updates are offline. New notifications appear when you
              reconnect.
            </p>
            <button
              type="button"
              className="btn outline"
              onClick={() => void inbox?.reconnect()}
            >
              Reconnect
            </button>
          </div>
        )}
        <p role="alert" className={message ? "alert" : undefined}>
          {message}
        </p>
        {view.history === "ready" && shown.length === 0 && (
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

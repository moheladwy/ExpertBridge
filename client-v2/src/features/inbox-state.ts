"use client";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { Inbox, InboxView } from "@/browser/inbox";
import type { Member } from "./member-gate";

const idle: InboxView = {
  rows: [],
  unread: 0,
  history: "loading",
  live: "connecting",
};
const none = () => () => {};
const empty = () => idle;

/**
 * The session-owned inbox shared by the header badge and the inbox page. SignalR loads lazily;
 * a different session generation never reads the previous one's store.
 */
export function useInbox(member: Member | null) {
  const [loaded, setLoaded] = useState<{
    session: Member["session"];
    inbox: Inbox;
  } | null>(null);
  const [failed, setFailed] = useState<Member["session"] | null>(null);
  useEffect(() => {
    if (!member) return;
    let live = true;
    import("@/browser/inbox")
      .then(({ inboxFor }) => {
        if (live && !member.session.signal.aborted)
          setLoaded({
            session: member.session,
            inbox: inboxFor(member.session, member.origin, member.profileId),
          });
      })
      .catch(() => {
        if (live) setFailed(member.session);
      });
    return () => {
      live = false;
    };
  }, [member]);
  const inbox =
    member && loaded?.session === member.session ? loaded.inbox : null;
  const view = useSyncExternalStore(
    inbox?.subscribe ?? none,
    inbox?.getSnapshot ?? empty,
    empty,
  );
  const unavailable = member !== null && failed === member.session;
  return {
    inbox,
    view: unavailable ? { ...view, history: "failed" as const } : view,
  };
}

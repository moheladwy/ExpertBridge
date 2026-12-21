import "client-only";
import { HubConnectionBuilder, LogLevel } from "@microsoft/signalr";
import type { Session } from "./session";
import { trustedOrigin } from "../contracts/origin";
import { safeReturn } from "../contracts/return-to";
import { entityId } from "../contracts/entity";
import { apiRequest, ApiFailure, failure, type Send } from "./api";
import { markAllRead, markRead } from "./notifications";
export type Notice = {
  id: string;
  message: string;
  isRead: boolean;
  createdAt: string | null;
  href: string | null;
};
// The API's comment links, rooted (/posts/:id/#comment-:id) or relative (comment votes emit
// posts/:id/#comment-:id). Job threads use /jobPostings/:id, which no client route serves.
const commentLink = /^\/?(posts|jobPostings)\/([^/#?]+)\/?#comment-([^/#?]+)$/;
// Raw action URLs never leave this boundary: only validated internal routes (with anchors) do.
export function noticeHref(value: unknown) {
  if (typeof value !== "string") return null;
  const comment = commentLink.exec(value);
  if (comment) {
    const [, kind, parent, id] = comment;
    if (!entityId(parent) || !entityId(id)) return null;
    return `${kind === "posts" ? "/posts/" : "/job/"}${parent}#comment-${id}`;
  }
  // Every other target must already be rooted; relative paths would resolve against /notifications.
  if (!value.startsWith("/")) return null;
  return safeReturn(value, "") || null;
}

/**
 * The inbox is read over REST; SignalR only adds pushes. `history` is the REST state,
 * `live` the push channel. Rows survive a dropped hub and are purged only on denial.
 */
export type InboxView = {
  rows: Notice[];
  unread: number;
  history: "loading" | "ready" | "failed" | "denied";
  live: "connecting" | "live" | "offline";
};
export type NoticeHub = {
  start: () => Promise<void>;
  stop: () => Promise<void>;
  /** Resolves once the server has added this connection to the recipient group. */
  joined: () => Promise<boolean>;
};
export type NoticeConnect = (events: {
  receive: (v: unknown) => void;
  reconnecting: () => void;
  reconnected: () => void;
  closed: () => void;
  token: () => Promise<string>;
}) => NoticeHub;

export const signalrInbox =
  (origin: string): NoticeConnect =>
  (events) => {
    const hub = new HubConnectionBuilder()
      .withUrl(trustedOrigin(origin) + "/api/notificationsHub", {
        accessTokenFactory: events.token,
        withCredentials: false,
      })
      .configureLogging(LogLevel.None)
      .withAutomaticReconnect()
      .build();
    hub.on("ReceiveNotification", events.receive);
    hub.onreconnecting(events.reconnecting);
    hub.onreconnected(events.reconnected);
    hub.onclose(events.closed);
    return {
      start: () => hub.start(),
      // Handlers stay registered: a manual reconnect stops and restarts this connection,
      // and events after close are ignored by the inbox itself.
      stop: () => hub.stop(),
      // ASP.NET dispatches invocations after OnConnectedAsync, which awaits group membership.
      joined: async () =>
        (await hub.invoke<string>("GetConnectionId")) === hub.connectionId,
    };
  };

const order = (a: Notice, b: Notice) =>
  (b.createdAt ? Date.parse(b.createdAt) : 0) -
  (a.createdAt ? Date.parse(a.createdAt) : 0);

export function openInbox(
  session: Session,
  origin: string,
  profile: string,
  {
    send,
    connect = signalrInbox(origin),
  }: { send?: Send; connect?: NoticeConnect } = {},
) {
  session.assertCurrent();
  if (!profile || !session.emailVerified) throw Error("Missing profile");
  const api = trustedOrigin(origin);
  const controller = new AbortController();
  const { signal } = controller;
  // AbortSignal may change across an await even where TS retains its earlier narrowing.
  const isStopped = () => signal.aborted;
  let revision = 0,
    syncing = 0;
  let rows = new Map<string, Notice>();
  // Pushes during a REST read, and reads this tab confirmed before the server list shows them.
  const gap = new Map<string, Notice>();
  const confirmed = new Set<string>();
  const listeners = new Set<() => void>();
  let view: InboxView = {
    rows: [],
    unread: 0,
    history: "loading",
    live: "connecting",
  };
  function publish(next: Partial<Omit<InboxView, "rows" | "unread">> = {}) {
    if (isStopped()) return;
    const list = [...rows.values()]
      .map((n) => (confirmed.has(n.id) ? { ...n, isRead: true } : n))
      .sort(order);
    view = {
      ...view,
      ...next,
      rows: list,
      unread: list.filter((n) => !n.isRead).length,
    };
    for (const listener of listeners) listener();
  }
  function notice(value: unknown): Notice | undefined {
    if (!value || typeof value !== "object") return;
    const { id, recipientId, message, isRead, createdAt, actionUrl } =
      value as Record<string, unknown>;
    if (
      recipientId !== profile ||
      typeof id !== "string" ||
      !id ||
      typeof message !== "string" ||
      typeof isRead !== "boolean"
    )
      return;
    return {
      id,
      message: message.slice(0, 2000),
      isRead,
      createdAt:
        typeof createdAt === "string" && !Number.isNaN(Date.parse(createdAt))
          ? createdAt
          : null,
      href: noticeHref(actionUrl),
    };
  }
  async function token() {
    signal.throwIfAborted();
    const value = await session.token();
    signal.throwIfAborted();
    return value;
  }
  function receive(value: unknown) {
    if (isStopped()) return;
    const n = notice(value);
    if (!n) return;
    if (syncing) gap.set(n.id, n);
    if (rows.has(n.id)) return;
    rows.set(n.id, n);
    publish();
  }
  function deny() {
    rows.clear();
    gap.clear();
    confirmed.clear();
    publish({ history: "denied", live: "offline" });
    close();
  }
  /** Authoritative REST read; also the catch-up after joining or rejoining the group. */
  async function sync() {
    if (isStopped()) return;
    const attempt = ++revision;
    syncing++;
    try {
      const reply = await apiRequest(
        session,
        api,
        "GET",
        "/api/notifications",
        {
          send,
          signal,
        },
      );
      if (isStopped()) return;
      if (reply.status === 401 || reply.status === 403) {
        deny();
        return;
      }
      if (!reply.ok) throw new ApiFailure(failure(reply.status));
      const all: unknown = await reply.json();
      if (isStopped() || attempt !== revision) return;
      if (!Array.isArray(all)) throw Error("Invalid inbox");
      const next = new Map<string, Notice>();
      for (const row of all) {
        const n = notice(row);
        if (n) next.set(n.id, n);
      }
      for (const [id, n] of gap) if (!next.has(id)) next.set(id, n);
      for (const id of confirmed)
        if (next.get(id)?.isRead) confirmed.delete(id);
      rows = next;
      publish({ history: "ready" });
    } catch {
      if (attempt === revision && !isStopped() && view.history !== "ready")
        publish({ history: "failed" });
    } finally {
      syncing--;
      if (!syncing) gap.clear();
    }
  }
  let hub: NoticeHub | null = null;
  async function join() {
    if (isStopped()) return;
    publish({ live: "connecting" });
    try {
      const current = hub;
      if (!current) return;
      await current.start();
      if (!(await current.joined())) throw Error("Unconfirmed group");
      if (isStopped()) return;
      publish({ live: "live" });
      // Anything sent between the first read and joining the group is recovered by ID.
      await sync();
    } catch {
      if (!isStopped()) publish({ live: "offline" });
    }
  }
  hub = connect({
    token,
    receive,
    reconnecting() {
      if (!isStopped()) publish({ live: "connecting" });
    },
    reconnected() {
      if (isStopped()) return;
      void hub
        ?.joined()
        .then((ok) => {
          if (!ok) throw Error("Unconfirmed group");
          publish({ live: "live" });
          return sync();
        })
        .catch(() => {
          if (!isStopped()) publish({ live: "offline" });
        });
    },
    closed() {
      if (!isStopped()) publish({ live: "offline" });
    },
  });
  function close() {
    if (isStopped()) return;
    controller.abort();
    revision++;
    session.signal.removeEventListener("abort", close);
    rows.clear();
    gap.clear();
    const current = hub;
    hub = null;
    void current?.stop().catch(() => {});
  }
  session.signal.addEventListener("abort", close, { once: true });
  void sync();
  void join();
  async function read(ids: string[] | "all") {
    if (isStopped()) throw new ApiFailure("reauth");
    if (ids === "all") {
      const before = [...rows.keys()];
      await markAllRead(session, api, send);
      for (const id of before) confirmed.add(id);
    } else
      for (const id of ids) {
        await markRead(session, api, id, send);
        confirmed.add(id);
      }
    if (!isStopped()) publish();
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => view,
    retry: () => sync(),
    /** Rejoin the push channel after it closed; history is re-read once joined. */
    reconnect: async () => {
      if (isStopped() || view.live !== "offline") return;
      await hub?.stop().catch(() => {});
      await join();
    },
    read,
    close,
  };
}
export type Inbox = ReturnType<typeof openInbox>;

// One inbox per session generation: the header badge and the inbox page share it, and a
// new login (even for the same UID) never sees the previous generation's rows.
const inboxes = new WeakMap<Session, Inbox>();
export function inboxFor(
  session: Session,
  origin: string,
  profile: string,
  deps?: { send?: Send; connect?: NoticeConnect },
) {
  let inbox = inboxes.get(session);
  if (!inbox) {
    inbox = openInbox(session, origin, profile, deps);
    inboxes.set(session, inbox);
  }
  return inbox;
}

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
// Thread parents a comment fragment may point into, with the client route each one opens.
// The API emits /posts/:id and /jobPostings/:id (no client route serves the latter); /job and
// /jobs are the client's own job aliases. Only the API's two spellings may be relative
// (comment votes emit posts/:id/#comment-:id, NotificationFacade.cs:128-129).
const threadParents: Record<string, { route: string; relative: boolean }> = {
  posts: { route: "/posts/", relative: true },
  jobPostings: { route: "/job/", relative: true },
  job: { route: "/job/", relative: false },
  jobs: { route: "/jobs/", relative: false },
  feed: { route: "/feed/", relative: false },
};
// Ledger routes whose second segment is an entity (GUID) rather than a literal like "create".
const entityRoutes = new Set([
  "posts",
  "feed",
  "job",
  "jobs",
  "my-jobs",
  "job-postings",
  "profile",
]);
const literalSegments = new Set(["create"]);

/** A comment target: `#comment-` followed by a GUID, nothing else. */
function commentTarget(fragment: string) {
  const id = fragment.slice("comment-".length);
  return fragment.startsWith("comment-") && entityId(id) ? id : null;
}

/**
 * Raw action URLs never leave this boundary: only validated internal routes (with anchors) do.
 * Every ID is validated before any fallback. A fragment that claims a comment must name a valid
 * comment on a known thread parent with a valid ID, in one of the known forms (optional
 * trailing slash, no query); otherwise the whole link is rejected rather than routed loosely.
 */
export function noticeHref(value: unknown) {
  if (typeof value !== "string" || value.length > 600) return null;
  const hashAt = value.indexOf("#");
  const fragment = hashAt < 0 ? null : value.slice(hashAt + 1);
  const beforeHash = hashAt < 0 ? value : value.slice(0, hashAt);
  if (fragment !== null && /^comment/i.test(fragment)) {
    if (beforeHash.includes("?")) return null;
    const rooted = beforeHash.startsWith("/");
    const segments = (rooted ? beforeHash.slice(1) : beforeHash)
      .replace(/\/$/, "")
      .split("/");
    const parent = Object.hasOwn(threadParents, segments[0])
      ? threadParents[segments[0]]
      : null;
    const comment = commentTarget(fragment);
    if (
      !parent ||
      (!rooted && !parent.relative) ||
      segments.length !== 2 ||
      !entityId(segments[1]) ||
      !comment
    )
      return null;
    return `${parent.route}${segments[1]}#comment-${comment}`;
  }
  // Every other target must already be rooted; relative paths would resolve against /notifications.
  if (!value.startsWith("/")) return null;
  const href = safeReturn(value, "");
  if (!href) return null;
  const segments = href.split(/[?#]/)[0].split("/");
  const first = segments.at(1) ?? "";
  const second = segments.at(2);
  if (
    entityRoutes.has(first) &&
    second !== undefined &&
    !literalSegments.has(second) &&
    !entityId(second)
  )
    return null;
  return href;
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
  // Set by any authorization failure (read, mark one, mark all). While set, nothing private is
  // shown or accepted: rows and the badge stay empty, pushes are dropped and the hub stays
  // down. Only a REST read started after the denial that succeeds proves authorization again.
  let denied = false;
  const blocked = () => isStopped() || denied;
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
    const list = denied
      ? []
      : [...rows.values()]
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
    if (blocked()) return;
    const n = notice(value);
    if (!n) return;
    if (syncing) gap.set(n.id, n);
    if (rows.has(n.id)) return;
    rows.set(n.id, n);
    publish();
  }
  /** Authorization was refused: purge, stop live delivery and discard every read in flight. */
  function deny() {
    if (isStopped()) return;
    denied = true;
    revision++;
    rows.clear();
    gap.clear();
    confirmed.clear();
    publish({ history: "denied", live: "offline" });
    void hub?.stop().catch(() => {});
  }
  // 401 and 403, and the API's unprovisioned-session 419, all mean authorization is not proven.
  const refused = (error: unknown) =>
    error instanceof ApiFailure &&
    (error.kind === "reauth" || error.kind === "denied");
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
      if (!reply.ok) throw new ApiFailure(failure(reply.status));
      const all: unknown = await reply.json();
      // A read started before a denial (or before a newer read) proves nothing.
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
      const recovered = denied;
      denied = false;
      publish({ history: "ready" });
      // Authorization is proven again: live delivery resumes.
      if (recovered) void join();
    } catch (error) {
      if (refused(error)) deny();
      else if (attempt === revision && !blocked() && view.history !== "ready")
        publish({ history: "failed" });
    } finally {
      syncing--;
      if (!syncing) gap.clear();
    }
  }
  let hub: NoticeHub | null = null;
  async function join() {
    if (blocked()) return;
    publish({ live: "connecting" });
    const current = hub;
    try {
      if (!current) return;
      await current.start();
      if (!(await current.joined())) throw Error("Unconfirmed group");
      if (blocked()) {
        // Denied while connecting: this connection must not keep delivering.
        if (!isStopped()) void current.stop().catch(() => {});
        return;
      }
      publish({ live: "live" });
      // Anything sent between the first read and joining the group is recovered by ID.
      await sync();
    } catch {
      if (!blocked()) publish({ live: "offline" });
    }
  }
  hub = connect({
    token,
    receive,
    reconnecting() {
      if (!blocked()) publish({ live: "connecting" });
    },
    reconnected() {
      if (blocked()) return;
      void hub
        ?.joined()
        .then((ok) => {
          if (!ok) throw Error("Unconfirmed group");
          if (blocked()) return;
          publish({ live: "live" });
          return sync();
        })
        .catch(() => {
          if (!blocked()) publish({ live: "offline" });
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
    if (denied) throw new ApiFailure("denied");
    try {
      if (ids === "all") {
        const before = [...rows.keys()];
        await markAllRead(session, api, send);
        // A denial while this was in flight already purged everything; keep it purged.
        if (!blocked()) for (const id of before) confirmed.add(id);
      } else
        for (const id of ids) {
          await markRead(session, api, id, send);
          if (!blocked()) confirmed.add(id);
        }
    } catch (error) {
      // Refusing a write to the inbox is the same loss of authorization as refusing the read.
      if (refused(error)) deny();
      throw error;
    }
    if (!blocked()) publish();
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => view,
    /** Re-read over REST; after a denial, only this read's success proves authorization again. */
    retry: () => sync(),
    /** Rejoin the push channel after it closed; history is re-read once joined. */
    reconnect: async () => {
      if (blocked() || view.live !== "offline") return;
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

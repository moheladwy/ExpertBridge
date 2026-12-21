import "client-only";
import { HubConnectionBuilder, LogLevel } from "@microsoft/signalr";
import type { Session } from "./session";
import { trustedOrigin } from "../contracts/origin";
import { safeReturn } from "../contracts/return-to";
import { entityId } from "../contracts/entity";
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
export function observeInbox(
  session: Session,
  origin: string,
  profile: string,
  update: (rows: Notice[], phase: "joining" | "live" | "offline") => void,
) {
  session.assertCurrent();
  if (!profile || !session.emailVerified) throw Error("Missing profile");
  const api = trustedOrigin(origin);
  const controller = new AbortController();
  const { signal } = controller;
  // AbortSignal may change across an await even where TS retains its earlier narrowing.
  const isStopped = () => signal.aborted;
  let revision = 0,
    live = false;
  const pending = new Map<string, Notice>();
  let rows = new Map<string, Notice>();
  function notice(value: unknown) {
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
  const hub = new HubConnectionBuilder()
    .withUrl(api + "/api/notificationsHub", {
      accessTokenFactory: token,
      withCredentials: false,
    })
    .configureLogging(LogLevel.None)
    .withAutomaticReconnect()
    .build();
  function receive(value: unknown) {
    if (isStopped()) return;
    const n = notice(value);
    if (!n) return;
    if (!live) {
      pending.set(n.id, n);
      return;
    }
    if (!rows.has(n.id)) {
      rows.set(n.id, n);
      update([...rows.values()], "live");
    }
  }
  function offline() {
    if (isStopped()) return;
    revision++;
    live = false;
    rows.clear();
    pending.clear();
    update([], "offline");
  }
  async function synchronize() {
    if (isStopped()) return;
    const attempt = ++revision;
    live = false;
    update([], "joining");
    const timeout = setTimeout(() => {
      if (attempt === revision) {
        offline();
        close();
      }
    }, 15000);
    try {
      // ASP.NET dispatches invocations after OnConnectedAsync; that method awaits group membership.
      const confirmed = await hub.invoke<string>("GetConnectionId");
      if (isStopped() || attempt !== revision) return;
      if (!confirmed || confirmed !== hub.connectionId)
        throw Error("Unconfirmed group");
      const bearer = await token();
      if (attempt !== revision || isStopped()) return;
      const reply = await fetch(api + "/api/notifications", {
        headers: { Authorization: "Bearer " + bearer },
        signal,
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
      });
      if (!reply.ok) throw Error("Cannot read inbox");
      const all = await reply.json();
      if (isStopped() || attempt !== revision) return;
      if (!Array.isArray(all)) throw Error("Invalid inbox");
      rows = new Map();
      for (const row of all) {
        const n = notice(row);
        if (n) rows.set(n.id, n);
      }
      for (const [id, n] of pending) if (!rows.has(id)) rows.set(id, n);
      pending.clear();
      live = true;
      update([...rows.values()], "live");
    } catch {
      if (attempt === revision) {
        offline();
        close();
      }
    } finally {
      clearTimeout(timeout);
    }
  }
  function close() {
    if (isStopped()) return;
    controller.abort();
    revision++;
    session.signal.removeEventListener("abort", close);
    hub.off("ReceiveNotification", receive);
    rows.clear();
    pending.clear();
    void hub.stop().catch(() => {});
  }
  hub.on("ReceiveNotification", receive);
  hub.onreconnecting(offline);
  hub.onclose(offline);
  hub.onreconnected(() => {
    void synchronize().catch(offline);
  });
  session.signal.addEventListener("abort", close, { once: true });
  void hub.start().then(synchronize).catch(offline);
  return close;
}

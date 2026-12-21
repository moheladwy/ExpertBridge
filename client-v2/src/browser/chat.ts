import type { Session } from "./session";
import type { Transport } from "./project-store";
import { trustedOrigin } from "../contracts/origin";
import { entityId } from "../contracts/entity";
export type Message = {
  id: string;
  senderId: string;
  content: string;
  createdAt: string;
  confirmation: boolean;
};
export type View = {
  phase:
    "connecting" | "reconnecting" | "syncing" | "live" | "offline" | "denied";
  messages: Message[];
};
export type Connect = (events: {
  ready: () => Promise<void>;
  reconnecting: () => void;
  closed: () => void;
  receive: (v: unknown) => void;
  token: () => Promise<string>;
}) => { start: () => Promise<void>; stop: () => Promise<void> };
function parse(input: unknown, chatId: string): Message | null {
  if (!input || typeof input !== "object") return null;
  const {
    id,
    senderId,
    content,
    createdAt,
    isConfirmationMessage,
    chatId: source,
  } = input as Record<string, unknown>;
  if (
    source !== chatId ||
    typeof id !== "string" ||
    !id ||
    typeof senderId !== "string" ||
    !senderId ||
    typeof content !== "string" ||
    typeof createdAt !== "string" ||
    !Number.isFinite(Date.parse(createdAt))
  )
    return null;
  return {
    id,
    senderId,
    content,
    createdAt,
    confirmation: isConfirmationMessage === true,
  };
}
export function openChat(
  session: Session,
  origin: string,
  chatId: string,
  notify: (v: View) => void,
  connect: Connect,
  transport: Transport = fetch,
) {
  session.assertCurrent();
  if (!session.emailVerified || !entityId(chatId))
    throw Error("Chat unavailable");
  const url = trustedOrigin(origin) + "/api/messages";
  const controller = new AbortController();
  const { signal } = controller;
  // AbortSignal may change across an await even where TS retains its earlier narrowing.
  const isStopped = () => signal.aborted;
  let phase: View["phase"] = "connecting",
    revision = 0,
    sending = false;
  let records = new Map<string, Message>();
  const buffer = new Map<string, Message>();
  function publish(next: View["phase"]) {
    if (isStopped()) return;
    phase = next;
    notify({
      phase,
      messages: [...records.values()].sort(
        (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt),
      ),
    });
  }
  function receive(value: unknown) {
    if (isStopped()) return;
    const message = parse(value, chatId);
    if (!message) return;
    if (phase !== "live") {
      buffer.set(message.id, message);
      return;
    }
    if (records.has(message.id)) return;
    records.set(message.id, message);
    publish("live");
  }
  async function token() {
    signal.throwIfAborted();
    const value = await session.token();
    signal.throwIfAborted();
    return value;
  }
  async function request(content?: string) {
    const bearer = await token();
    session.assertCurrent();
    signal.throwIfAborted();
    const headers = new Headers({ Authorization: "Bearer " + bearer });
    if (content) headers.set("Content-Type", "application/json");
    return transport(
      new Request(content ? url : url + "?chatId=" + chatId, {
        method: content ? "POST" : "GET",
        headers,
        body: content ? JSON.stringify({ chatId, content }) : undefined,
        signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
        cache: "no-store",
        credentials: "omit",
        referrerPolicy: "no-referrer",
        redirect: "error",
      }),
    );
  }
  function denied() {
    records.clear();
    buffer.clear();
    publish("denied");
    close();
  }
  async function ready() {
    if (isStopped()) return;
    const attempt = ++revision;
    publish("syncing");
    try {
      const res = await request();
      if (isStopped() || attempt !== revision) return;
      if ([401, 403, 404].includes(res.status)) {
        denied();
        return;
      }
      if (!res.ok) throw Error();
      const rows: unknown = await res.json();
      if (isStopped() || attempt !== revision) return;
      if (!Array.isArray(rows)) throw Error();
      const next = new Map<string, Message>();
      for (const row of rows) {
        const m = parse(row, chatId);
        if (!m) throw Error();
        next.set(m.id, m);
      }
      for (const [key, m] of buffer) next.set(key, m);
      buffer.clear();
      records = next;
      publish("live");
    } catch {
      if (attempt === revision) publish("offline");
    }
  }
  const hub = connect({
    token,
    ready,
    receive,
    reconnecting() {
      revision++;
      publish("reconnecting");
    },
    closed() {
      revision++;
      publish("offline");
    },
  });
  function close() {
    if (isStopped()) return;
    controller.abort();
    session.signal.removeEventListener("abort", close);
    revision++;
    records.clear();
    buffer.clear();
    void hub.stop().catch(() => {});
  }
  session.signal.addEventListener("abort", close, { once: true });
  void hub.start().catch(() => {
    publish("offline");
  });
  const isLive = () => phase === "live";
  async function send(input: string) {
    const content = input.trim();
    if (
      sending ||
      isStopped() ||
      !isLive() ||
      !content ||
      content.length > 1000
    )
      return "blocked";
    sending = true;
    try {
      const res = await request(content);
      if (isStopped()) return "blocked";
      if ([401, 403, 404].includes(res.status)) {
        denied();
        return "blocked";
      }
      if (!res.ok) throw Error();
      const data = await res.json();
      if (isStopped()) return "blocked";
      if (!parse(data, chatId)) throw Error();
      receive(data);
      return "sent";
    } catch {
      if (isLive() && !isStopped()) await ready();
      return "unknown";
    } finally {
      sending = false;
    }
  }
  return { close, send };
}

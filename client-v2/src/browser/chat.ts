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
/**
 * History is read over REST whether or not the hub is up; the hub only adds live delivery.
 * `phase` describes realtime delivery, `history` the authoritative REST read.
 */
export type View = {
  phase: "connecting" | "reconnecting" | "live" | "offline" | "denied";
  history: "loading" | "ready" | "failed" | "denied";
  messages: Message[];
};
export type SendOutcome = "sent" | "unknown" | "failed" | "blocked";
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
    history: View["history"] = "loading",
    revision = 0,
    syncing = 0,
    sending = false;
  let records = new Map<string, Message>();
  // Live events that arrive while a history read is in flight: the read may predate them.
  const gap = new Map<string, Message>();
  function publish() {
    if (isStopped()) return;
    notify({
      phase,
      history,
      messages: [...records.values()].sort(
        (a, b) =>
          Date.parse(a.createdAt) - Date.parse(b.createdAt) ||
          (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      ),
    });
  }
  function receive(value: unknown) {
    if (isStopped() || history === "denied") return;
    const message = parse(value, chatId);
    if (!message) return;
    if (syncing) gap.set(message.id, message);
    if (records.has(message.id)) return;
    records.set(message.id, message);
    publish();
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
    gap.clear();
    history = "denied";
    phase = "denied";
    publish();
    close();
  }
  /** Authoritative REST read; also the catch-up after every (re)join. */
  async function sync() {
    if (isStopped() || history === "denied") return;
    const attempt = ++revision;
    syncing++;
    try {
      const res = await request();
      if (isStopped()) return;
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
      for (const [key, m] of gap) next.set(key, m);
      records = next;
      history = "ready";
      publish();
    } catch {
      if (attempt === revision && !isStopped() && history !== "ready") {
        history = "failed";
        publish();
      }
    } finally {
      syncing--;
      if (!syncing) gap.clear();
    }
  }
  const hub = connect({
    token,
    async ready() {
      if (isStopped() || history === "denied") return;
      phase = "live";
      publish();
      // Messages sent while the connection was joining are recovered by ID.
      await sync();
    },
    receive,
    reconnecting() {
      if (isStopped() || history === "denied") return;
      phase = "reconnecting";
      publish();
    },
    closed() {
      if (isStopped() || history === "denied") return;
      phase = "offline";
      publish();
    },
  });
  function close() {
    if (isStopped()) return;
    controller.abort();
    session.signal.removeEventListener("abort", close);
    revision++;
    records.clear();
    gap.clear();
    void hub.stop().catch(() => {});
  }
  session.signal.addEventListener("abort", close, { once: true });
  publish();
  void sync();
  void hub.start().catch(() => {
    if (isStopped() || history === "denied") return;
    phase = "offline";
    publish();
  });
  /**
   * One deliberate POST. An uncertain outcome is never retried automatically: history is
   * re-read instead, and only the member can choose to send again.
   */
  async function send(input: string): Promise<SendOutcome> {
    const content = input.trim();
    if (
      sending ||
      isStopped() ||
      history === "denied" ||
      !content ||
      content.length > 1000
    )
      return "blocked";
    sending = true;
    let outcome: SendOutcome = "unknown";
    try {
      const res = await request(content);
      if (isStopped()) return "blocked";
      if ([401, 403, 404].includes(res.status)) {
        denied();
        return "blocked";
      }
      if (res.status >= 400 && res.status < 500) return "failed";
      if (!res.ok) throw Error();
      const data = await res.json();
      if (isStopped()) return "blocked";
      if (!parse(data, chatId)) throw Error();
      receive(data);
      return "sent";
    } catch {
      outcome = "unknown";
    } finally {
      sending = false;
    }
    await sync();
    return outcome;
  }
  return {
    close,
    send,
    retry: () => sync(),
  };
}

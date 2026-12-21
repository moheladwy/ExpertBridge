"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Access } from "@/browser/coordinator";
import type { Project } from "@/browser/project-store";
import { openChat, type View } from "@/browser/chat";
import { Button, Field } from "@/design-system/controls";
import { Icon } from "@/design-system/identity";
import { useDraft, useLeaveWarning } from "./use-draft";
const isText = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;
const live = {
  connecting: "Connecting to live updates…",
  reconnecting: "Reconnecting…",
  live: "Connected",
  denied: "Access to this chat has ended.",
  offline: "Live updates are offline. Messages still load and send.",
};
function stamp(iso: string) {
  const d = new Date(iso);
  return {
    short: d.toLocaleString("en", {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }),
    exact: d.toLocaleString("en", { dateStyle: "full", timeStyle: "short" }),
  };
}
export function ProjectChat({
  project,
  access,
}: {
  project: Project;
  access: Extract<Access, { kind: "ready" }>;
}) {
  const [view, set] = useState<View>({
    phase: "connecting",
    history: "loading",
    messages: [],
  });
  // An unsent message is private: kept only in this tab's memory for this session (J16, L4),
  // so a route retry brings it back; an ambiguous resume (BFCache, lock), a fresh sign-in,
  // another account or logout never sees it.
  const kept = useDraft<string>({
    name: "chat:" + project.chatId,
    validate: isText,
    sensitive: true,
  });
  const [draft, setDraft] = useState(() => kept.restored ?? "");
  const [sending, busy] = useState(false);
  // While a message is being sent the field is frozen, so its outcome (clearing the field
  // after "sent") never discards text typed after it was sent (L5).
  const inFlight = useRef(false);
  const change = (next: string) => {
    setDraft(next);
    if (next) kept.save(next);
    else kept.discard();
  };
  useLeaveWarning(Boolean(draft.trim()), kept.status);
  const [outcome, report] = useState<"" | "unknown" | "failed">("");
  const [behind, setBehind] = useState(false);
  const chat = useRef<ReturnType<typeof openChat> | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const seen = useRef(0);
  useEffect(() => {
    let active = true;
    import("@/browser/messaging")
      .then(({ messaging }) => {
        if (active && !access.session.signal.aborted)
          chat.current = openChat(
            access.session,
            access.origin,
            project.chatId,
            set,
            messaging(access.origin),
          );
      })
      .catch(() => {
        if (active) set({ phase: "offline", history: "failed", messages: [] });
      });
    return () => {
      active = false;
      chat.current?.close();
      chat.current = null;
    };
  }, [access, project.chatId]);
  // Follow the newest message while the reader is at the end; otherwise offer a jump.
  useLayoutEffect(() => {
    const box = log.current;
    const count = view.messages.length;
    if (!box || count === seen.current) return;
    const grew = count > seen.current;
    seen.current = count;
    if (pinned.current) box.scrollTop = box.scrollHeight;
    else if (grew) setBehind(true);
  }, [view.messages]);
  const latest = () => {
    const box = log.current;
    if (!box) return;
    box.scrollTop = box.scrollHeight;
    pinned.current = true;
    setBehind(false);
    box.querySelector<HTMLElement>("li:last-child")?.focus();
  };
  const blocked = view.history === "denied" || sending;
  return (
    <section className="paper conversation" aria-label="Project messages">
      <p role="status">{live[view.phase]}</p>
      {view.history === "loading" && (
        <p role="status" className="muted">
          Loading messages…
        </p>
      )}
      {view.history === "failed" && (
        <div className="stack snug">
          <p role="alert">Messages could not load.</p>
          <button
            type="button"
            className="btn outline"
            onClick={() => void chat.current?.retry()}
          >
            Try again
          </button>
        </div>
      )}
      <div
        ref={log}
        role="log"
        aria-label="Messages"
        aria-relevant="additions"
        tabIndex={0}
        className="eb-chat-log"
        onScroll={(e) => {
          const box = e.currentTarget;
          pinned.current =
            box.scrollHeight - box.scrollTop - box.clientHeight < 48;
          if (pinned.current) setBehind(false);
        }}
      >
        <ol role="list">
          {view.messages.map((item) => {
            const time = stamp(item.createdAt);
            return (
              <li
                key={item.id}
                tabIndex={-1}
                data-own={item.senderId === access.profileId}
              >
                <strong>
                  {item.confirmation
                    ? "Project update"
                    : item.senderId === access.profileId
                      ? "You"
                      : project.role === "Worker"
                        ? "Hirer"
                        : "Worker"}
                </strong>
                <p dir="auto">{item.content}</p>
                <small className="muted">
                  <time dateTime={item.createdAt} title={time.exact}>
                    {time.short}
                  </time>
                </small>
              </li>
            );
          })}
        </ol>
      </div>
      {behind && (
        <button type="button" className="btn outline" onClick={latest}>
          <Icon name="arrow-down" />
          Jump to latest message
        </button>
      )}
      {view.history === "ready" && !view.messages.length && (
        <p>No messages yet. Send the first one below.</p>
      )}
      {view.history !== "denied" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const current = chat.current;
            if (!current || blocked || inFlight.current || !draft.trim())
              return;
            inFlight.current = true;
            busy(true);
            void current
              .send(draft)
              .then((result) => {
                if (current !== chat.current || access.session.signal.aborted)
                  return;
                inFlight.current = false;
                busy(false);
                report(
                  result === "unknown" || result === "failed" ? result : "",
                );
                if (result === "sent") {
                  change("");
                  pinned.current = true;
                }
              })
              .catch(reportError);
          }}
        >
          <Field
            label="Write a message"
            autoComplete="off"
            dir="auto"
            maxLength={1000}
            value={draft}
            readOnly={sending}
            onChange={(event) => {
              if (inFlight.current) return;
              change(event.target.value);
              report("");
            }}
          />
          {outcome === "unknown" && (
            <p role="alert">
              Delivery is uncertain. Check the conversation before sending
              again.
            </p>
          )}
          {outcome === "failed" && (
            <p role="alert">
              This message was not sent. Edit it and try again.
            </p>
          )}
          <Button
            type="submit"
            disabled={blocked || !draft.trim()}
            loading={sending}
            loadingLabel="Sending…"
          >
            <Icon name="send" />
            {outcome === "unknown" ? "Send again" : "Send"}
          </Button>
        </form>
      )}
    </section>
  );
}

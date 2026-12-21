"use client";
import { useEffect, useRef, useState } from "react";
import type { Access } from "@/browser/coordinator";
import type { Project } from "@/browser/project-store";
import { openChat, type View } from "@/browser/chat";
import { Button, Field } from "@/design-system/controls";
import { Icon } from "@/design-system/identity";
const status = {
  connecting: "Connecting…",
  reconnecting: "Reconnecting…",
  live: "Connected",
  syncing: "Checking for messages…",
  denied: "Access to this chat has ended.",
  offline: "Chat is offline.",
};
export function ProjectChat({
  project,
  access,
}: {
  project: Project;
  access: Extract<Access, { kind: "ready" }>;
}) {
  const [view, set] = useState<View>({ phase: "connecting", messages: [] });
  const [draft, change] = useState("");
  const [sending, busy] = useState(false);
  const [unknown, warn] = useState(false);
  const chat = useRef<ReturnType<typeof openChat> | null>(null);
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
        if (active) set({ phase: "offline", messages: [] });
      });
    return () => {
      active = false;
      chat.current?.close();
      chat.current = null;
    };
  }, [access, project.chatId]);
  const disabled = view.phase !== "live" || sending;
  return (
    <section className="paper conversation" aria-label="Project messages">
      <p role="status">{status[view.phase]}</p>
      <div role="log" aria-label="Messages" aria-relevant="additions">
        <ol role="list">
          {view.messages.map((item) => (
            <li key={item.id} data-own={item.senderId === access.profileId}>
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
            </li>
          ))}
        </ol>
      </div>
      {view.phase === "live" && !view.messages.length && (
        <p>No messages yet. Send the first one below.</p>
      )}
      {view.phase !== "denied" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const current = chat.current;
            if (!current || disabled || !draft.trim()) return;
            busy(true);
            void current
              .send(draft)
              .then((outcome) => {
                if (current !== chat.current || access.session.signal.aborted)
                  return;
                busy(false);
                warn(outcome === "unknown");
                if (outcome === "sent") change("");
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
              change(event.target.value);
              warn(false);
            }}
          />
          {unknown && (
            <p role="alert">
              Delivery is uncertain. Check the conversation before sending
              again.
            </p>
          )}
          <Button
            type="submit"
            disabled={disabled || !draft.trim()}
            loading={sending}
            loadingLabel="Sending…"
          >
            <Icon name="send" />
            {unknown ? "Send again" : "Send"}
          </Button>
        </form>
      )}
    </section>
  );
}

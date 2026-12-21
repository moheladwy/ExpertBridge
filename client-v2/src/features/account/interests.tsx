"use client";
import { useEffect, useId, useState } from "react";
import { Icon } from "@/design-system/identity";
import {
  interestName,
  maxInterests,
  minInterests,
} from "@/contracts/account-form";
import { useAccess, useAttempt } from "../access";
import { useAccountRedirect } from "./redirect";
import { AccountProblem } from "./status";

// Shown when suggestions cannot load; the onboarding API also accepts custom interests.
const starter = [
  "woodworking",
  "furniture",
  "interiors",
  "restoration",
  "architecture",
  "tiling",
  "lighting",
  "masonry",
  "plumbing",
  "upholstery",
  "drafting",
  "photography",
  "plastering",
  "gardening",
];
const title = (name: string) =>
  name.replace(/(^|\s)\p{Ll}/gu, (c) => c.toUpperCase());

export function InterestsPanel() {
  const access = useAccess();
  const { redirecting } = useAccountRedirect(access, "onboarding");
  const { attempt, pending, message, tone, say } = useAttempt();
  const [options, setOptions] = useState<string[]>(starter);
  const [chosen, setChosen] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const inputId = useId();
  const session = access.kind === "onboarding" ? access.session : null;
  const origin = access.kind === "onboarding" ? access.origin : "";
  useEffect(() => {
    if (!session) return;
    let live = true;
    import("@/browser/onboarding")
      .then(({ loadInterests }) => loadInterests(session, origin))
      .then((names) => {
        if (live && names.length) setOptions(names.slice(0, 40));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [session, origin]);
  if (access.kind !== "onboarding")
    return (
      <div className="stack airy">
        <span className="mono upper ink">Your community</span>
        <h1>What do you work on?</h1>
        {redirecting ? (
          <p role="status">Continuing…</p>
        ) : (
          <AccountProblem access={access} />
        )}
      </div>
    );
  const toggle = (name: string) => {
    say("");
    if (chosen.includes(name)) setChosen(chosen.filter((x) => x !== name));
    else if (chosen.length >= maxInterests)
      say(`You can choose up to ${maxInterests} topics.`);
    else setChosen([...chosen, name]);
  };
  const visible = [...options, ...chosen.filter((c) => !options.includes(c))];
  return (
    <div className="stack airy">
      <span className="mono upper ink">Your community</span>
      <h1>What do you work on?</h1>
      <p>
        Pick at least five topics to personalize your feed. You can also add
        your own.
      </p>
      <form
        className="search"
        onSubmit={(event) => {
          event.preventDefault();
          const name = interestName(draft);
          if (!name) {
            say("Type a topic to add.");
            return;
          }
          setDraft("");
          if (!chosen.includes(name)) toggle(name);
        }}
      >
        <label htmlFor={inputId} className="eb-visually-hidden">
          Add an interest
        </label>
        <input
          id={inputId}
          value={draft}
          maxLength={64}
          placeholder="Add an interest"
          onChange={(e) => {
            setDraft(e.target.value);
          }}
        />
        <button type="submit" className="btn">
          Add
        </button>
      </form>
      <ul className="chips eb-chiplist" aria-label="Topics">
        {visible.map((name) => {
          const on = chosen.includes(name);
          return (
            <li key={name}>
              <button
                type="button"
                className={on ? "chip on" : "chip"}
                aria-pressed={on}
                onClick={() => {
                  toggle(name);
                }}
              >
                {on && <Icon name="check" />}
                {title(name)}
              </button>
            </li>
          );
        })}
      </ul>
      <div className="between divide">
        <b aria-live="polite">{chosen.length} selected</b>
        <button
          type="button"
          className="btn"
          disabled={pending}
          onClick={() => {
            if (chosen.length < minInterests) {
              say(
                `Pick at least ${minInterests} topics. ${minInterests - chosen.length} more to go.`,
              );
              return;
            }
            void attempt(async (a) => {
              const { saveInterests } = await import("@/browser/onboarding");
              const result = await saveInterests(
                access.session,
                access.origin,
                chosen,
              );
              if (result === "invalid")
                throw Object.assign(Error(), { code: "onboarding/invalid" });
              if (result !== "ok")
                throw Object.assign(Error(), {
                  code:
                    result === "reauth"
                      ? "auth/user-token-expired"
                      : "account/unavailable",
                });
              await a.refresh();
            });
          }}
        >
          {pending ? "Saving…" : "Open my feed"}
          {!pending && <Icon name="arrow-right" />}
        </button>
      </div>
      <p
        role={
          tone === "error" || message.startsWith("Pick") ? "alert" : "status"
        }
        className={message ? "alert" : undefined}
      >
        {message}
      </p>
    </div>
  );
}

"use client";
import { useEffect, useId, useState } from "react";
import { Icon } from "@/design-system/identity";
import { maxInterests, minInterests } from "@/contracts/account-form";
import {
  canonicalInterest,
  matchInterests,
  type Interest,
} from "@/contracts/interests";
import { useAccess, useAttempt } from "../access";
import { useAccountRedirect } from "./redirect";
import { AccountProblem } from "./status";
import { owned } from "@/browser/session";

// Shown when suggestions cannot load; the onboarding API also accepts custom interests.
const starter: Interest[] = [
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
].map((name) => ({ name, arabic: "" }));
// Topics shown before the person types or asks for the whole catalog.
const firstShown = 40;
const title = (name: string) =>
  name.replace(/(^|\s)\p{Ll}/gu, (c) => c.toUpperCase());

export function InterestsPanel() {
  const access = useAccess();
  const { redirecting } = useAccountRedirect(access, "onboarding");
  const { attempt, pending, message, tone, say } = useAttempt();
  const [options, setOptions] = useState<Interest[]>(starter);
  const [chosen, setChosen] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [showAll, setShowAll] = useState(false);
  const inputId = useId();
  const session = access.kind === "onboarding" ? access.session : null;
  const origin = access.kind === "onboarding" ? access.origin : "";
  useEffect(() => {
    if (!session) return;
    let live = true;
    import("@/browser/onboarding")
      .then(({ loadInterests }) => loadInterests(session, origin))
      .then((catalog) => {
        if (live && catalog.length) setOptions(catalog);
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
  // Typing filters the whole catalog in English or Arabic; otherwise show the first topics.
  const typed = draft.trim();
  const matches = typed
    ? matchInterests(options, typed)
    : showAll
      ? options
      : options.slice(0, firstShown);
  const custom = chosen
    .filter((c) => !options.some((o) => o.name === c))
    .map((name) => ({ name, arabic: "" }));
  const visible = [
    ...matches,
    ...custom.filter((c) => !matches.some((m) => m.name === c.name)),
  ];
  return (
    <div className="stack airy">
      <span className="mono upper ink">Your community</span>
      <h1>What do you work on?</h1>
      <p>
        Pick at least five topics to personalize your feed. Type in English or
        Arabic to find a topic, or add your own.
      </p>
      <form
        className="search"
        onSubmit={(event) => {
          event.preventDefault();
          const name = canonicalInterest(options, draft);
          if (!name) {
            say("Type a topic to add.");
            return;
          }
          setDraft("");
          if (chosen.includes(name)) say(`${title(name)} is already selected.`);
          else toggle(name);
        }}
      >
        <label htmlFor={inputId} className="eb-visually-hidden">
          Add an interest
        </label>
        <input
          id={inputId}
          value={draft}
          maxLength={64}
          dir="auto"
          placeholder="Add an interest"
          aria-describedby={inputId + "-count"}
          onChange={(e) => {
            setDraft(e.target.value);
          }}
        />
        <button type="submit" className="btn">
          Add
        </button>
      </form>
      <p id={inputId + "-count"} className="small muted" aria-live="polite">
        {typed
          ? `${matches.length} matching ${matches.length === 1 ? "topic" : "topics"}`
          : `${options.length} topics`}
      </p>
      <ul className="chips eb-chiplist" aria-label="Topics">
        {visible.map(({ name, arabic }) => {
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
                {arabic && (
                  <span lang="ar" dir="rtl">
                    {" · " + arabic}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      {!typed && !showAll && options.length > firstShown && (
        <button
          type="button"
          className="btn outline"
          onClick={() => {
            setShowAll(true);
          }}
        >
          Show all {options.length} topics
        </button>
      )}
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
              // Each step settles only for the session that started it (K1): a late import
              // or reply after logout or another sign-in never refreshes the next account.
              const session = access.session;
              const { saveInterests } = await owned(
                session,
                import("@/browser/onboarding"),
              );
              const result = await owned(
                session,
                saveInterests(
                  session,
                  access.origin,
                  chosen,
                  undefined,
                  options,
                ),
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

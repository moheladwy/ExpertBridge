"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { Icon } from "@/design-system/identity";
import { wrapModalFocus } from "@/design-system/modal-focus";
import { searchable, searchMin, searchQuery } from "@/contracts/profile";
import {
  clearRecent,
  pageStore,
  readRecent,
  saveRecent,
  searchHref,
  type RecentSearch,
  type SearchKind,
} from "@/browser/recent-searches";

export const kindLabel = (kind: SearchKind) => {
  switch (kind) {
    case "p":
      return "Posts";
    case "u":
      return "People";
    case "jobs":
      return "Jobs";
  }
};
const searchKinds = ["p", "u", "jobs"] as const;

/**
 * Global search from every page (legacy NavBar + SearchDialog): category, suggestions,
 * job shortcuts and the owner's five most recent typed searches. Ctrl/⌘+K or "/" opens it.
 */
export function SearchLauncher({
  owner,
  member,
}: {
  /** Recent-search owner (member UID or guest); null while identity is unknown. */
  owner: string | null;
  member: boolean;
}) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<SearchKind>("p");
  const [term, setTerm] = useState("");
  const [error, setError] = useState("");
  const [recent, setRecent] = useState<RecentSearch[]>([]);
  const id = useId();
  // Whose history `recent` holds; null while nothing was read (identity unknown at opening).
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const show = () => {
    setRecent(owner ? readRecent(pageStore(), owner) : []);
    setLoadedFor(owner);
    setError("");
    if (!dialog.current?.open) dialog.current?.showModal();
    setOpen(true);
    input.current?.focus();
  };
  const showRef = useRef(show);
  useEffect(() => {
    showRef.current = show;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const element = e.target;
      const typing =
        element instanceof Element &&
        (("isContentEditable" in element &&
          element.isContentEditable === true) ||
          ["INPUT", "TEXTAREA", "SELECT"].includes(element.tagName));
      if (
        (e.key.toLowerCase() === "k" && (e.ctrlKey || e.metaKey)) ||
        (e.key === "/" && !typing && !e.ctrlKey && !e.metaKey && !e.altKey)
      ) {
        e.preventDefault();
        showRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, []);
  // A different person (or a sign-out) never sees the previous owner's typed text or history.
  // While identity is re-checked (owner null) nothing is cleared or shown from storage.
  const [shownFor, setShownFor] = useState(owner);
  const changedPerson =
    owner !== null && shownFor !== null && shownFor !== owner;
  if (owner !== null && shownFor !== owner) {
    setShownFor(owner);
    if (changedPerson) {
      setTerm("");
      setRecent([]);
      setLoadedFor(null);
    }
  }
  // Opened while identity was being checked (a first check, or a re-check after Back or a tab
  // switch): once the same or first owner is known, show their history. A different person's
  // dialog is closed below instead.
  if (open && owner !== null && !changedPerson && loadedFor !== owner) {
    setLoadedFor(owner);
    setRecent(readRecent(pageStore(), owner));
  }
  const lastOwner = useRef(owner);
  useEffect(() => {
    if (owner === null) return;
    if (lastOwner.current !== null && lastOwner.current !== owner)
      dialog.current?.close();
    lastOwner.current = owner;
  }, [owner]);
  const go = (href: string) => {
    dialog.current?.close();
    router.push(href);
  };
  const run = (k: SearchKind, raw: string, extra?: URLSearchParams) => {
    const q = searchQuery(raw);
    if (!searchable(q)) {
      setError(`Type at least ${searchMin} characters.`);
      input.current?.focus();
      return;
    }
    if (owner) setRecent(saveRecent(pageStore(), owner, { term: q, kind: k }));
    setTerm("");
    go(searchHref(k, q, extra));
  };
  const q = searchQuery(term);
  const matches = q
    ? recent.filter((r) => r.term.toLowerCase().includes(q.toLowerCase()))
    : [];
  return (
    <>
      <button
        ref={opener}
        type="button"
        className="ico"
        aria-label="Search"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-keyshortcuts="Control+K Meta+K /"
        title="Search (Ctrl K)"
        onClick={show}
      >
        <Icon name="search" />
      </button>
      <dialog
        ref={dialog}
        className="eb-search-dialog"
        aria-labelledby={id + "-title"}
        onKeyDown={wrapModalFocus}
        onClose={() => {
          setOpen(false);
          setError("");
          opener.current?.focus();
        }}
      >
        <div className="stack">
          <div className="between">
            <h2 className="eb-h3" id={id + "-title"}>
              Search ExpertBridge
            </h2>
            <button
              type="button"
              className="ico"
              aria-label="Close search"
              onClick={() => dialog.current?.close()}
            >
              <Icon name="x" />
            </button>
          </div>
          <form
            role="search"
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              run(kind, term);
            }}
          >
            <fieldset className="eb-search-kinds">
              <legend>Search in</legend>
              {searchKinds.map((k) => (
                <label key={k} className={k === kind ? "chip on" : "chip"}>
                  <input
                    type="radio"
                    name={id + "-kind"}
                    value={k}
                    checked={k === kind}
                    onChange={() => {
                      setKind(k);
                    }}
                  />
                  {kindLabel(k)}
                </label>
              ))}
            </fieldset>
            <div className="search">
              <label htmlFor={id + "-q"} className="eb-visually-hidden">
                Search for
              </label>
              <input
                ref={input}
                id={id + "-q"}
                type="search"
                dir="auto"
                maxLength={200}
                autoComplete="off"
                placeholder={`Search ${kindLabel(kind).toLowerCase()}…`}
                value={term}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? id + "-error" : undefined}
                onChange={(e) => {
                  setTerm(e.target.value);
                  setError("");
                }}
              />
              <button type="submit" className="btn">
                <Icon name="search" />
                Search
              </button>
            </div>
            {error && (
              <span className="field-error" id={id + "-error"} role="alert">
                {error}
              </span>
            )}
          </form>
          {searchable(q) ? (
            <section className="stack snug" aria-label="Suggestions">
              <h3 className="small muted">Suggestions</h3>
              <ul className="eb-search-list">
                {searchKinds.map((k) => (
                  <li key={k}>
                    <button
                      type="button"
                      className="menuitem tool"
                      aria-label={`Search ${kindLabel(k).toLowerCase()} for ${q}`}
                      onClick={() => {
                        run(k, q);
                      }}
                    >
                      <Icon name="search" />
                      Search {kindLabel(k).toLowerCase()} for “<bdi>{q}</bdi>”
                    </button>
                  </li>
                ))}
                <li>
                  <button
                    type="button"
                    className="menuitem tool"
                    aria-label={`Remote jobs for ${q}`}
                    onClick={() => {
                      run("jobs", q, new URLSearchParams({ isRemote: "true" }));
                    }}
                  >
                    <Icon name="monitor-smartphone" />
                    Remote jobs for “<bdi>{q}</bdi>”
                  </button>
                </li>
                {matches.map((r) => (
                  <li key={"m" + r.kind + r.term}>
                    <button
                      type="button"
                      className="menuitem tool"
                      aria-label={`Search ${kindLabel(r.kind).toLowerCase()} again for ${r.term}`}
                      onClick={() => {
                        run(r.kind, r.term);
                      }}
                    >
                      <Icon name="history" />
                      <bdi>{r.term}</bdi>
                      <span className="small muted">
                        {" "}
                        · {kindLabel(r.kind)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : (
            recent.length > 0 && (
              <section className="stack snug" aria-label="Recent searches">
                <div className="between">
                  <h3 className="small muted">Recent searches</h3>
                  <button
                    type="button"
                    className="tool"
                    onClick={() => {
                      if (owner) clearRecent(pageStore(), owner);
                      setRecent([]);
                      input.current?.focus();
                    }}
                  >
                    Clear
                  </button>
                </div>
                <ul className="eb-search-list">
                  {recent.map((r) => (
                    <li key={r.kind + r.term}>
                      <button
                        type="button"
                        className="menuitem tool"
                        aria-label={`Search ${kindLabel(r.kind).toLowerCase()} again for ${r.term}`}
                        onClick={() => {
                          run(r.kind, r.term);
                        }}
                      >
                        <Icon name="history" />
                        <bdi>{r.term}</bdi>
                        <span className="small muted">
                          {" "}
                          · {kindLabel(r.kind)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )
          )}
          <nav className="stack snug" aria-label="Job shortcuts">
            <h3 className="small muted">Shortcuts</h3>
            <div className="actions">
              <Link
                className="tool"
                href="/jobs"
                onClick={() => dialog.current?.close()}
              >
                <Icon name="briefcase-business" />
                Browse all jobs
              </Link>
              {member ? (
                <Link
                  className="tool"
                  href="/my-jobs"
                  onClick={() => dialog.current?.close()}
                >
                  <Icon name="bookmark" />
                  My jobs
                </Link>
              ) : null}
            </div>
          </nav>
        </div>
      </dialog>
    </>
  );
}

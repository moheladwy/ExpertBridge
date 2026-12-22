"use client";
import Link from "next/link";
import { useState } from "react";

/** Attempts to re-render in place before only the manual escapes remain. */
export const maxRetries = 2;

/** A chunk from an older deployment that the host no longer serves (or a dropped download). */
export function isStaleChunk(error: unknown) {
  if (!(error instanceof Error)) return false;
  return (
    error.name === "ChunkLoadError" ||
    /loading (css )?chunk|dynamically imported module|importing a module script failed/i.test(
      error.message,
    )
  );
}

/**
 * Retries spent per address in this page load. A reset re-renders the failed subtree, and when
 * it throws again the boundary mounts this fallback afresh, so the count cannot live in
 * component state: it would start over on every remount and a persistent failure could loop.
 * A quiet minute starts a new count, so a later, unrelated failure gets its own retries.
 */
const spent = new Map<string, { tries: number; at: number }>();
export const retryWindow = 60_000;
function address() {
  return typeof window === "undefined"
    ? ""
    : window.location.pathname + window.location.search;
}
function triesFor(key: string, now = Date.now()) {
  const entry = spent.get(key);
  return entry && now - entry.at < retryWindow ? entry.tries : 0;
}

/**
 * Route and root error fallback. Retry re-renders in place (the access provider and its
 * in-memory drafts above the boundary survive, and editors restore their drafts); it is
 * bounded across remounts so a persistent failure cannot loop. Reloading is only ever the
 * visitor's choice, and the page says what it may cost.
 */
export function Recovery({
  error,
  reset,
  boundary = "route",
}: {
  error: Error & { digest?: string };
  reset: () => void;
  /** The route boundary and the root (layout) boundary each have their own retries. */
  boundary?: "route" | "root";
}) {
  const [key] = useState(() => boundary + " " + address());
  const [tries, setTries] = useState(() => triesFor(key));
  const stale = isStaleChunk(error);
  const left = maxRetries - tries;
  return (
    <section className="stack card" aria-labelledby="recovery-title">
      <h1 id="recovery-title">
        {stale ? "ExpertBridge has been updated" : "Something went wrong"}
      </h1>
      <p role="alert">
        {stale
          ? "Part of this page could not be loaded, probably because a newer version was released."
          : "This page stopped working. Nothing was sent on your behalf."}
      </p>
      <div className="actions">
        {left > 0 && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              const next = triesFor(key) + 1;
              spent.set(key, { tries: next, at: Date.now() });
              setTries(next);
              reset();
            }}
          >
            Try again
          </button>
        )}
        <button
          type="button"
          className={left > 0 ? "btn outline" : "btn"}
          onClick={() => {
            window.location.reload();
          }}
        >
          Reload page
        </button>
        <Link className="btn outline" href="/home">
          Go to the community
        </Link>
      </div>
      <p className="muted">
        {left > 0
          ? "Try again keeps unsent questions, jobs, comments, offers, applications, messages, profile edits and attachments. "
          : "Trying again did not help. "}
        Reloading or leaving may discard text you have not sent.
      </p>
      {error.digest && <p className="muted mono">Reference: {error.digest}</p>}
    </section>
  );
}

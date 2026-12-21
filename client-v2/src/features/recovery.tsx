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
 * Route and root error fallback. Retry re-renders in place (the access provider and its
 * in-memory drafts above the boundary survive); it is bounded so a persistent failure cannot
 * loop. Reloading is only ever the visitor's choice, and the page says what it may cost.
 */
export function Recovery({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const [tries, setTries] = useState(0);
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
              setTries((n) => n + 1);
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
          ? "Try again keeps what you have typed elsewhere on this page. "
          : "Trying again did not help. "}
        Reloading or leaving may discard text you have not sent.
      </p>
      {error.digest && <p className="muted mono">Reference: {error.digest}</p>}
    </section>
  );
}

"use client";
import Link from "next/link";
import { useAccessRetry, useAttempt, type AccessState } from "../access";

const copy: Partial<Record<AccessState["kind"], string>> = {
  checking: "Checking your session…",
  configuration: "Sign-in is unavailable on this site.",
  conflict:
    "We could not match your sign-in to an ExpertBridge profile. Try again, or sign out and use the method you registered with.",
  denied: "This account cannot use ExpertBridge.",
  reauth: "Your session has expired. Sign in again.",
  unavailable:
    "We could not reach ExpertBridge. Check your connection and try again.",
};
const stale =
  "We could not load sign-in. ExpertBridge may have been updated, or your connection dropped.";

/** Sign-in code failed to load: bounded retry in place, or a manual reload the visitor chooses. */
function LoadProblem() {
  const retry = useAccessRetry();
  return (
    <div className="stack">
      <p className="alert" role="alert">
        {stale}
      </p>
      <div className="actions">
        <button type="button" className="btn" onClick={retry}>
          Try again
        </button>
        <button
          type="button"
          className="btn outline"
          onClick={() => {
            window.location.reload();
          }}
        >
          Reload page
        </button>
      </div>
      <p className="muted">
        Try again keeps what you have typed. Reloading loads the latest version
        but may discard unsaved text.
      </p>
    </div>
  );
}

/** Shared recovery for account states that no form can resolve on its own. */
export function AccountProblem({ access }: { access: AccessState }) {
  const { attempt, pending, message, tone } = useAttempt();
  if (access.kind === "configuration" && access.cause === "load")
    return <LoadProblem />;
  const text = copy[access.kind];
  if (!text) return null;
  const recoverable = !["checking", "configuration"].includes(access.kind);
  return (
    <div className="stack">
      <p
        className={access.kind === "checking" ? "muted" : "alert"}
        role={access.kind === "checking" ? "status" : "alert"}
      >
        {text}
      </p>
      {access.kind === "configuration" && (
        <p>
          <Link className="action" href="/">
            Go to the home page
          </Link>
        </p>
      )}
      {recoverable && (
        <div className="actions">
          <button
            type="button"
            className="btn"
            disabled={pending}
            onClick={() => void attempt((a) => a.refresh())}
          >
            Try again
          </button>
          <button
            type="button"
            className="btn outline"
            disabled={pending}
            onClick={() => void attempt((a) => a.logout())}
          >
            Sign out
          </button>
        </div>
      )}
      <p
        role={tone === "error" ? "alert" : "status"}
        className={tone === "error" && message ? "alert" : "muted"}
      >
        {message}
      </p>
    </div>
  );
}

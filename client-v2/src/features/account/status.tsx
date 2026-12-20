"use client";
import { useAttempt, type AccessState } from "../access";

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

/** Shared recovery for account states that no form can resolve on its own. */
export function AccountProblem({ access }: { access: AccessState }) {
  const { attempt, pending, message, tone } = useAttempt();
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

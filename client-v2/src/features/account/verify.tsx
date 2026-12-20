"use client";
import Link from "next/link";
import { useAccess, useAttempt } from "../access";
import { useAccountRedirect } from "./redirect";
import { AccountProblem } from "./status";

export function VerifyPanel() {
  const access = useAccess();
  const { redirecting } = useAccountRedirect(access, "verify");
  const { attempt, pending, message, tone, say } = useAttempt();
  if (access.kind !== "verify")
    return (
      <>
        <h1>Check your inbox</h1>
        {redirecting ? (
          <p role="status">Continuing…</p>
        ) : (
          <AccountProblem access={access} />
        )}
      </>
    );
  return (
    <>
      <div className="stack snug">
        <h1>Check your inbox</h1>
        <p>
          We sent a verification link to{" "}
          <strong>
            <bdi>{access.email}</bdi>
          </strong>
          . Open it, then return here to continue.
        </p>
      </div>
      <div className="stack">
        <button
          type="button"
          className="btn eb-fill"
          disabled={pending}
          onClick={() =>
            void attempt(async (a) => {
              await a.refresh();
            }).then((ok) => {
              // A still-unverified identity stays on this page; say so instead of silently doing nothing.
              if (ok)
                say(
                  "If your email is verified, we’ll continue automatically. Otherwise open the link and try again.",
                );
            })
          }
        >
          I’ve verified my email
        </button>
        <button
          type="button"
          className="btn outline eb-fill"
          disabled={pending}
          onClick={() =>
            void attempt((a) => a.verify(), "We sent a new verification email.")
          }
        >
          Resend verification email
        </button>
        <p
          role={tone === "error" ? "alert" : "status"}
          className={
            message ? (tone === "error" ? "alert" : "note") : undefined
          }
        >
          {message}
        </p>
        <p className="row eb-centerrow">
          <Link
            className="action"
            href="/login"
            onClick={(event) => {
              event.preventDefault();
              void attempt((a) => a.logout());
            }}
          >
            Back to sign in
          </Link>
        </p>
      </div>
    </>
  );
}

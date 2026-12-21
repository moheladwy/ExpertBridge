"use client";
import Link from "next/link";
import type { ReactNode } from "react";
import type { Enrollment } from "@/browser/coordinator";
import { useAccess, useAttempt } from "../access";
import { useAccountRedirect } from "./redirect";
import { AccountProblem } from "./status";

/** C26 states only what really happened to the binding and the verification mail. */
function Outcome({
  email,
  enrollment = {},
}: {
  email: string;
  enrollment?: Enrollment;
}) {
  const address = (
    <strong>
      <bdi>{email}</bdi>
    </strong>
  );
  const lines: ReactNode[] = [];
  if (enrollment.mail === "sent")
    lines.push(
      <p key="mail">
        We sent a verification link to {address}. Open it, then return here to
        continue.
      </p>,
    );
  else if (enrollment.mail === "pending")
    lines.push(
      <p key="mail" role="status">
        Sending a verification link to {address}…
      </p>,
    );
  else if (enrollment.mail === "failed")
    lines.push(
      <p key="mail" className="alert" role="alert">
        We could not send a verification link to {address}. Use “Resend
        verification email” to try again.
      </p>,
    );
  else
    lines.push(
      <p key="mail">
        {address} is not verified yet. Open the link we emailed you, or send a
        new one.
      </p>,
    );
  if (enrollment.binding === "pending")
    lines.push(
      <p key="binding" role="status" className="muted">
        Finishing your account setup…
      </p>,
    );
  else if (enrollment.binding === "conflict")
    lines.push(
      <p key="binding" className="alert" role="alert">
        We could not set up your ExpertBridge profile. It may already exist with
        another sign-in method. Sign out and use that method.
      </p>,
    );
  else if (enrollment.binding === "unavailable")
    lines.push(
      <p key="binding" className="note" role="status">
        We could not finish your account setup yet. We will try again after you
        verify your email.
      </p>,
    );
  return <div className="stack snug">{lines}</div>;
}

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
        <Outcome email={access.email} enrollment={access.enrollment} />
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
          disabled={pending || access.enrollment?.mail === "pending"}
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

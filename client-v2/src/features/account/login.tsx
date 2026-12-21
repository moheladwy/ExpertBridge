"use client";
import Link from "next/link";
import { useState } from "react";
import { FormField } from "./field";
import { emailError } from "@/contracts/account-form";
import { withReturn } from "@/contracts/return-to";
import { useAccess, useAttempt } from "../access";
import { GoogleMark } from "../art";
import { useAccountRedirect } from "./redirect";
import { AccountProblem } from "./status";

export function LoginForm() {
  const access = useAccess();
  const { returnTo, redirecting } = useAccountRedirect(access, "signin");
  const { attempt, pending, message, tone, say } = useAttempt();
  const [errors, setErrors] = useState<{ email?: string; password?: string }>(
    {},
  );
  const [email, setEmail] = useState("");
  const ready = access.kind === "guest";
  const busy = pending || redirecting || !ready;
  if (!ready && access.kind !== "checking")
    return (
      <>
        <h1>Welcome back</h1>
        {redirecting ? (
          <p role="status">Signing you in…</p>
        ) : (
          <AccountProblem access={access} />
        )}
      </>
    );
  return (
    <>
      <div className="stack snug">
        <h1>Welcome back</h1>
        <p className="muted">Sign in to your ExpertBridge account.</p>
      </div>
      <form
        className="stack"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const address = String(data.get("email") ?? "").trim();
          const password = String(data.get("password") ?? "");
          const next = {
            email: emailError(address),
            password: password ? undefined : "Enter your password.",
          };
          setErrors(next);
          if (next.email || next.password) return;
          void attempt((a) => a.email(address, password));
        }}
      >
        <FormField
          label="Email address"
          type="email"
          name="email"
          autoComplete="email"
          inputMode="email"
          aria-required="true"
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
          }}
          error={errors.email}
        />
        <FormField
          label="Password"
          type="password"
          name="password"
          autoComplete="current-password"
          aria-required="true"
          error={errors.password}
        />
        <div className="row eb-end">
          <button
            type="button"
            className="action"
            disabled={busy}
            onClick={() => {
              const problem = emailError(email);
              if (problem) {
                setErrors({
                  email:
                    "Enter your email address first, then choose Forgot password.",
                });
                return;
              }
              setErrors({});
              void attempt(
                (a) => a.reset(email.trim()),
                "If an account uses that email, we sent a link to reset your password.",
              );
            }}
          >
            Forgot password?
          </button>
        </div>
        <button
          type="submit"
          className="btn eb-fill"
          disabled={busy}
          aria-busy={pending || undefined}
        >
          {pending ? "Signing in…" : "Sign in"}
        </button>
        <button
          type="button"
          className="btn outline eb-fill"
          disabled={busy}
          onClick={() => {
            say("");
            void attempt((a) => a.google());
          }}
        >
          <GoogleMark />
          Continue with Google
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
          <span className="muted">New to ExpertBridge?</span>
          <Link className="action" href={withReturn("/signup", returnTo)}>
            Create account
          </Link>
        </p>
      </form>
    </>
  );
}

"use client";
import Link from "next/link";
import { useState } from "react";
import { FormField } from "./field";
import { validateSignup, type SignupErrors } from "@/contracts/account-form";
import { withReturn } from "@/contracts/return-to";
import { useAccess, useAttempt } from "../access";
import { GoogleMark } from "../art";
import { useAccountRedirect } from "./redirect";
import { AccountProblem } from "./status";

export function SignupForm() {
  const access = useAccess();
  const { returnTo, redirecting } = useAccountRedirect(access, "signin");
  const { attempt, pending, message, tone } = useAttempt();
  const [errors, setErrors] = useState<SignupErrors>({});
  const ready = access.kind === "guest";
  const busy = pending || redirecting || !ready;
  if (!ready && access.kind !== "checking")
    return (
      <>
        <h1>Create your account</h1>
        {redirecting ? (
          <p role="status">Opening your account…</p>
        ) : (
          <AccountProblem access={access} />
        )}
      </>
    );
  return (
    <>
      <div className="stack snug">
        <h1>Create your account</h1>
        <p className="muted">Meet the people behind the work.</p>
      </div>
      <form
        className="stack"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const form = {
            firstName: String(data.get("firstName") ?? ""),
            lastName: String(data.get("lastName") ?? ""),
            email: String(data.get("email") ?? ""),
            password: String(data.get("password") ?? ""),
            confirmPassword: String(data.get("confirmPassword") ?? ""),
          };
          const next = validateSignup(form);
          setErrors(next);
          if (Object.keys(next).length) {
            const first = Object.keys(next)[0];
            (
              event.currentTarget.elements.namedItem(
                first,
              ) as HTMLElement | null
            )?.focus();
            return;
          }
          void attempt((a) => a.signup(form));
        }}
      >
        <div className="split">
          <FormField
            label="First name"
            name="firstName"
            autoComplete="given-name"
            aria-required="true"
            error={errors.firstName}
          />
          <FormField
            label="Last name"
            name="lastName"
            autoComplete="family-name"
            aria-required="true"
            error={errors.lastName}
          />
        </div>
        <FormField
          label="Email address"
          type="email"
          name="email"
          autoComplete="email"
          inputMode="email"
          aria-required="true"
          error={errors.email}
        />
        <FormField
          label="Create password"
          type="password"
          name="password"
          autoComplete="new-password"
          aria-required="true"
          hint="12+ characters with uppercase, lowercase, a number and a symbol."
          error={errors.password}
        />
        <FormField
          label="Confirm password"
          type="password"
          name="confirmPassword"
          autoComplete="new-password"
          aria-required="true"
          error={errors.confirmPassword}
        />
        <button
          type="submit"
          className="btn eb-fill"
          disabled={busy}
          aria-busy={pending || undefined}
        >
          {pending ? "Creating account…" : "Create account"}
        </button>
        <button
          type="button"
          className="btn outline eb-fill"
          disabled={busy}
          onClick={() => void attempt((a) => a.google())}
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
          <span className="muted">Already a member?</span>
          <Link className="action" href={withReturn("/login", returnTo)}>
            Sign in
          </Link>
        </p>
      </form>
    </>
  );
}

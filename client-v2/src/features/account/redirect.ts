"use client";
import { useEffect, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { safeReturn, withReturn } from "@/contracts/return-to";
import type { AccessState } from "../access";

export type Stage = "signin" | "verify" | "onboarding";

function subscribe(notify: () => void) {
  window.addEventListener("popstate", notify);
  return () => {
    window.removeEventListener("popstate", notify);
  };
}
const read = () => new URLSearchParams(window.location.search).get("returnTo");
const none = () => null;

/** Read `returnTo` after hydration; it never reaches server rendering. */
export function useReturnTo() {
  return useSyncExternalStore(subscribe, read, none);
}

/** Move the visitor to the one route that matches their account state; no loops. */
export function destination(
  access: AccessState,
  stage: Stage,
  returnTo: string | null,
) {
  const next = safeReturn(returnTo);
  switch (access.kind) {
    case "guest":
      // The original destination survives sign-in; an incomplete account is sent on to
      // verification or onboarding with it.
      return stage === "signin" ? null : withReturn("/login", returnTo);
    case "verify":
      return stage === "verify" ? null : withReturn("/verify-email", returnTo);
    case "onboarding":
      return stage === "onboarding"
        ? null
        : withReturn("/onboarding", returnTo);
    case "ready":
      return next;
    default:
      return null;
  }
}

export function useAccountRedirect(access: AccessState, stage: Stage) {
  const router = useRouter();
  const returnTo = useReturnTo();
  const target = destination(access, stage, returnTo);
  useEffect(() => {
    if (target) router.replace(target);
  }, [router, target]);
  return { returnTo, redirecting: Boolean(target) };
}

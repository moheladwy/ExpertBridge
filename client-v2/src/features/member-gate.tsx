"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { withReturn } from "@/contracts/return-to";
import { useAccess } from "./access";
import { AccountProblem } from "./account/status";
import type { Access } from "@/browser/coordinator";

export type Member = Extract<Access, { kind: "ready" }>;

/** Where an incomplete account must go before a protected page; null when it may stay. */
export function gateTarget(kind: string, here: string) {
  if (kind === "guest") return withReturn("/login", here);
  if (kind === "verify") return withReturn("/verify-email", here);
  if (kind === "onboarding") return withReturn("/onboarding", here);
  return null;
}

/** Protected client surface: only a ready member reaches `children`. */
export function MemberGate({
  title,
  children,
}: {
  title: string;
  children: (member: Member) => ReactNode;
}) {
  const access = useAccess();
  const path = usePathname() ?? "/home";
  const router = useRouter();
  const target = gateTarget(
    access.kind,
    path + (typeof window === "undefined" ? "" : window.location.search),
  );
  useEffect(() => {
    if (target) router.replace(target);
  }, [router, target]);
  if (access.kind === "ready") return <>{children(access)}</>;
  return (
    <section className="stack card" aria-labelledby="gate-title">
      <h1 id="gate-title">{title}</h1>
      {target ? (
        <p role="status">
          Redirecting…{" "}
          <Link className="action" href={target}>
            Continue
          </Link>
        </p>
      ) : (
        <AccountProblem access={access} />
      )}
    </section>
  );
}

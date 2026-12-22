"use client";
import Link from "next/link";
import type { ComponentProps } from "react";
import { returnHere, withReturn } from "@/contracts/return-to";
import { useHere } from "./member-gate";

type Fragment = `#${string}`;

/**
 * The sign-in link for an action on this document. It returns to the validated current address
 * (query and fragment included, J19/L7), changing only an intentional target `fragment`, and
 * falls back to `self` while server rendering or when the address is another document.
 */
export function useSignInHere(self: string, fragment?: Fragment) {
  return withReturn("/login", returnHere(useHere(), self, fragment));
}

/** A `Link` to sign-in that comes back to this page; see `useSignInHere`. */
export function SignInHere({
  self,
  fragment,
  ...props
}: Omit<ComponentProps<typeof Link>, "href"> & {
  self: string;
  fragment?: Fragment;
}) {
  return <Link {...props} href={useSignInHere(self, fragment)} />;
}

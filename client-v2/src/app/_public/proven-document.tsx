"use client";
import type { ReactNode } from "react";
import type { Visible } from "@/browser/visibility";
import { ProofGate } from "@/features/visibility";
import { Site } from "@/features/site";

const framed = (children: ReactNode) => <Site>{children}</Site>;

/** A post or job document re-proven when restored from the router cache (#413 K5). */
export function ProvenDocument(props: {
  kind: Visible;
  id: string;
  token: string;
  self: string;
  children: ReactNode;
}) {
  return <ProofGate {...props} frame={framed} />;
}

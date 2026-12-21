"use client";
import { PublicUnavailable } from "../../_public/unavailable";

// Throttled, unreachable or unreadable profile reads: a 500 with no profile content.
export default function Unavailable({
  error,
}: {
  error: Error & { digest?: string };
}) {
  return <PublicUnavailable error={error} noun="Profile" />;
}

"use client";
import { PublicUnavailable } from "../../_public/unavailable";

// Throttled, unreachable or unreadable visibility checks: a 500 with no post content.
export default function Unavailable({
  error,
}: {
  error: Error & { digest?: string };
}) {
  return <PublicUnavailable error={error} noun="Post" />;
}

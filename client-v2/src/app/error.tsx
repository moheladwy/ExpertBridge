"use client";
import { Recovery } from "@/features/recovery";

// Route-level recovery: the root layout (access provider, drafts) stays mounted.
export default function RouteError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main>
      <Recovery error={error} reset={reset} />
    </main>
  );
}

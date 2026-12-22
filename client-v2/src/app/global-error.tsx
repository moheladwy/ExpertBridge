"use client";
import { Recovery } from "@/features/recovery";

// Last resort when the root layout itself fails: it renders its own document, without the
// layout's styles or providers, so it depends on nothing that might have failed.
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, sans-serif", margin: "2rem" }}>
        <main>
          <Recovery error={error} reset={reset} boundary="root" />
        </main>
      </body>
    </html>
  );
}

import type { Metadata } from "next";
import { Suspense } from "react";
import { Site } from "@/features/site";
import { Search } from "@/features/search/search";

export const metadata: Metadata = {
  title: "Search jobs | ExpertBridge",
  robots: { index: false, follow: true },
};

export default function Page() {
  return (
    <Site>
      <Suspense
        fallback={
          <div className="layout">
            <p role="status">Loading…</p>
          </div>
        }
      >
        <Search kind="jobs" />
      </Suspense>
    </Site>
  );
}

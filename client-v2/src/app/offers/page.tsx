import type { Metadata } from "next";
import { Suspense } from "react";
import { Site } from "@/features/site";
import { Offers } from "@/features/jobs/offers";

export const metadata: Metadata = {
  title: "Offers | ExpertBridge",
  robots: { index: false, follow: false },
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
        <Offers />
      </Suspense>
    </Site>
  );
}

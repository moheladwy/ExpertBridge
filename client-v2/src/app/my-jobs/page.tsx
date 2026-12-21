import type { Metadata } from "next";
import { Suspense } from "react";
import { Site } from "@/features/site";
import { MyJobs } from "@/features/jobs/my-jobs";

export const metadata: Metadata = {
  title: "My jobs | ExpertBridge",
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
        <MyJobs />
      </Suspense>
    </Site>
  );
}

import type { Metadata } from "next";
import { Suspense } from "react";
import { Site } from "@/features/site";
import { CreateJob } from "@/features/jobs/job-form";

export const metadata: Metadata = {
  title: "Post a job | ExpertBridge",
  robots: { index: false, follow: false },
};

export default function Page() {
  return (
    <Site>
      <Suspense fallback={<p role="status">Loading…</p>}>
        <CreateJob />
      </Suspense>
    </Site>
  );
}

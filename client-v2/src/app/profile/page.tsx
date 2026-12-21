import type { Metadata } from "next";
import { Suspense } from "react";
import { Site } from "@/features/site";
import { MyProfile } from "@/features/profiles/my-profile";

export const metadata: Metadata = {
  title: "My profile | ExpertBridge",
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
        <MyProfile />
      </Suspense>
    </Site>
  );
}

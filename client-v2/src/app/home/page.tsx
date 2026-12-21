import type { Metadata } from "next";
import { Site } from "@/features/site";
import { Feed } from "@/features/posts/feed";
import { CommunityAside } from "@/features/posts/aside";

// The feed loads in the browser. The side column's open work uses runtime settings, so the shell
// renders per request instead of ISR (which failed at regeneration with a static-to-dynamic
// error); it streams in after the document and reads only the job feed.
export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Community | ExpertBridge",
  description:
    "Questions and answers from people who build, repair and design.",
};

export default function Home() {
  return (
    <Site>
      <div className="layout">
        <Feed />
        <CommunityAside
          related={["suggested-jobs", "suggested-experts", "top-experts"]}
        />
      </div>
    </Site>
  );
}

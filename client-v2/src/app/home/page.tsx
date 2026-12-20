import type { Metadata } from "next";
import { Site } from "@/features/site";
import { Feed } from "@/features/posts/feed";
import { CommunityAside } from "@/features/posts/aside";

// The shell and side column are static; the feed loads in the browser for guests and members.
export const revalidate = 300;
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

import type { Metadata } from "next";
import { Site } from "@/features/site";
import { CreatePost } from "@/features/posts/edit-post";
import { OakPlate } from "@/features/art";

// The literal segment wins over /posts/[postId], so "create" is never read as a post ID.
export const metadata: Metadata = {
  title: "Ask a question | ExpertBridge",
  robots: { index: false, follow: false },
};

export default function Page() {
  return (
    <Site>
      <div className="layout">
        <CreatePost />
        <aside className="stack airy">
          <section className="stack card">
            <div className="stack snug">
              <h2 className="eb-h3">Get a useful answer</h2>
              <p className="muted">
                Explain what you have tried. Include measurements, materials and
                a photo if you can.
              </p>
            </div>
            <OakPlate label="" />
          </section>
        </aside>
      </div>
    </Site>
  );
}

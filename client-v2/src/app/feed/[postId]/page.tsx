import type { Metadata } from "next";
import {
  DiscussionPage,
  discussionMetadata,
} from "@/features/posts/discussion-page";

// C06: the feed entry renders the same document as C04; its canonical is /posts/:id.
export const dynamic = "force-dynamic";
type Props = { params: Promise<{ postId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return discussionMetadata((await params).postId);
}

export default async function FeedPost({ params }: Props) {
  return <DiscussionPage postId={(await params).postId} from="feed" />;
}

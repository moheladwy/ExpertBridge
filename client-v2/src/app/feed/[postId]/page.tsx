import type { Metadata } from "next";
import {
  DiscussionPage,
  discussionMetadata,
} from "@/features/posts/discussion-page";
import { discussion } from "@/server/public-content/discussion";
import { requireVisible } from "@/server/public-content/visibility";

// C06: the feed entry renders the same document as C04; its canonical is /posts/:id.
export const dynamic = "force-dynamic";
type Props = { params: Promise<{ postId: string }> };

// Status first: 404/403/500 are decided before any post content or metadata is produced.
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { postId } = await params;
  requireVisible(await discussion(postId));
  return discussionMetadata(postId);
}

export default async function FeedPost({ params }: Props) {
  const { postId } = await params;
  requireVisible(await discussion(postId));
  return <DiscussionPage postId={postId} from="feed" />;
}

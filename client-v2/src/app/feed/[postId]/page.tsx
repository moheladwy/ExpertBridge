import type { Metadata } from "next";
import {
  DiscussionPage,
  discussionMetadata,
} from "@/features/posts/discussion-page";
import { discussion } from "@/server/public-content/discussion";
import {
  documentToken,
  requireVisible,
} from "@/server/public-content/visibility";
import { ProvenDocument } from "../../_public/proven-document";
import { DocumentHead, routeMetadata } from "../../_public/document-head";

// C06: the feed entry renders the same document as C04; its canonical is /posts/:id.
export const dynamic = "force-dynamic";
type Props = { params: Promise<{ postId: string }> };

// Status first: 404/403 (and 429/503 in src/proxy.ts) are decided before any post content or metadata is produced.
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { postId } = await params;
  requireVisible(await discussion(postId));
  // Content metadata is rendered inside the visibility gate (DocumentHead).
  return routeMetadata(await discussionMetadata(postId));
}

export default async function FeedPost({ params }: Props) {
  const { postId } = await params;
  requireVisible(await discussion(postId));
  // A restored copy of this payload (soft Back, router cache) is re-proven before it shows.
  return (
    <ProvenDocument
      kind="post"
      id={postId}
      token={documentToken()}
      self={"/feed/" + postId}
    >
      <DocumentHead meta={await discussionMetadata(postId)} />
      <DiscussionPage postId={postId} from="feed" />
    </ProvenDocument>
  );
}

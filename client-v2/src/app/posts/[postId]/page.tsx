import type { Metadata } from "next";
import {
  DiscussionPage,
  discussionMetadata,
} from "@/features/posts/discussion-page";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ postId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return discussionMetadata((await params).postId);
}

export default async function Post({ params }: Props) {
  return <DiscussionPage postId={(await params).postId} from="direct" />;
}

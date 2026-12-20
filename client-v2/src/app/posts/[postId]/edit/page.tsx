import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { entityId } from "@/contracts/entity";
import { Site } from "@/features/site";
import { EditPost } from "@/features/posts/edit-post";

export const metadata: Metadata = {
  title: "Edit post | ExpertBridge",
  robots: { index: false, follow: false },
};
type Props = { params: Promise<{ postId: string }> };

// Private document: no post data is rendered on the server.
export default async function Page({ params }: Props) {
  const { postId } = await params;
  if (!entityId(postId)) notFound();
  return (
    <Site>
      <EditPost postId={postId} />
    </Site>
  );
}

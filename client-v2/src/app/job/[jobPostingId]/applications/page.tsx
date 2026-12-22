import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { entityId } from "@/contracts/entity";
import { Site } from "@/features/site";
import { Applications } from "@/features/jobs/applications";

export const metadata: Metadata = {
  title: "Applications | ExpertBridge",
  robots: { index: false, follow: false },
};
type Props = { params: Promise<{ jobPostingId: string }> };

// Private document: data loads in the browser for the signed-in member only.
export default async function Page({ params }: Props) {
  const id = (await params).jobPostingId;
  if (!entityId(id)) notFound();
  return (
    <Site>
      <Applications id={id} />
    </Site>
  );
}

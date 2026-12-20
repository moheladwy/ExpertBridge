import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { entityId } from "@/contracts/entity";
import { Site } from "@/features/site";
import { EditJob } from "@/features/jobs/job-form";

export const metadata: Metadata = {
  title: "Edit job | ExpertBridge",
  robots: { index: false, follow: false },
};
type Props = { params: Promise<{ jobPostingId: string }> };

// Private document: data loads in the browser for the signed-in member only.
export default async function Page({ params }: Props) {
  const id = (await params).jobPostingId;
  if (!entityId(id)) notFound();
  return (
    <Site>
      <EditJob id={id} />
    </Site>
  );
}

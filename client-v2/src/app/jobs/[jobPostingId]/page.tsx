import type { Metadata } from "next";
import { JobPage, jobMetadata } from "@/features/jobs/job-page";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ jobPostingId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return jobMetadata((await params).jobPostingId);
}

export default async function JobFromFeed({ params }: Props) {
  return <JobPage id={(await params).jobPostingId} from="feed" />;
}

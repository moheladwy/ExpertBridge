import type { Metadata } from "next";
import { JobPage, jobMetadata } from "@/features/jobs/job-page";
import { jobListing } from "@/server/public-content/job";
import { requireVisible } from "@/server/public-content/visibility";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ jobPostingId: string }> };

// Status first: 404/403/500 are decided before any job content or metadata is produced.
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { jobPostingId } = await params;
  requireVisible(await jobListing(jobPostingId));
  return jobMetadata(jobPostingId);
}

export default async function JobFromFeed({ params }: Props) {
  const { jobPostingId } = await params;
  requireVisible(await jobListing(jobPostingId));
  return <JobPage id={jobPostingId} from="feed" />;
}

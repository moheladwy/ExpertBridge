import type { Metadata } from "next";
import { JobPage, jobMetadata } from "@/features/jobs/job-page";
import { jobListing } from "@/server/public-content/job";
import {
  documentToken,
  requireVisible,
} from "@/server/public-content/visibility";
import { ProvenDocument } from "../../_public/proven-document";
import { DocumentHead, routeMetadata } from "../../_public/document-head";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ jobPostingId: string }> };

// Status first: 404/403 (and 429/503 in src/proxy.ts) are decided before any job content or metadata is produced.
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { jobPostingId } = await params;
  requireVisible(await jobListing(jobPostingId));
  // Content metadata is rendered inside the visibility gate (DocumentHead).
  return routeMetadata(await jobMetadata(jobPostingId));
}

export default async function JobFromFeed({ params }: Props) {
  const { jobPostingId } = await params;
  requireVisible(await jobListing(jobPostingId));
  // A restored copy of this payload (soft Back, router cache) is re-proven before it shows.
  return (
    <ProvenDocument
      kind="job"
      id={jobPostingId}
      token={documentToken()}
      self={"/jobs/" + jobPostingId}
    >
      <DocumentHead meta={await jobMetadata(jobPostingId)} />
      <JobPage id={jobPostingId} from="feed" />
    </ProvenDocument>
  );
}

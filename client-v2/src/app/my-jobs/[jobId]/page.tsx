import { notFound } from "next/navigation";
import { entityId } from "@/contracts/entity";
import { Shell } from "@/features/shell";
import { ProjectAccess } from "@/features/project-access";
export const dynamic = "force-dynamic";
export const metadata = {
  title: "Project chat · ExpertBridge",
  robots: { index: false, follow: false },
};
export default async function ProjectPage({
  params,
}: {
  params: Promise<{ jobId: string }>;
}) {
  const { jobId } = await params;
  if (!entityId(jobId)) notFound();
  return (
    <Shell items={[{ label: "Project chat", href: "#project" }]}>
      <div className="reading" id="project">
        <h1>Project chat</h1>
        <ProjectAccess key={jobId} id={jobId} />
      </div>
    </Shell>
  );
}

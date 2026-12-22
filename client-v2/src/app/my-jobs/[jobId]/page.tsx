import Link from "next/link";
import { notFound } from "next/navigation";
import { entityId } from "@/contracts/entity";
import { Icon } from "@/design-system/identity";
import { Site } from "@/features/site";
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
    <Site>
      <div className="reading" id="project">
        <div className="between">
          <Link className="action" href="/my-jobs">
            <Icon name="arrow-left" />
            My jobs
          </Link>
        </div>
        <h1>Project chat</h1>
        <ProjectAccess key={jobId} id={jobId} />
      </div>
    </Site>
  );
}

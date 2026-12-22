import type { Metadata } from "next";
import { Suspense } from "react";
import { trustedOrigin } from "@/contracts/origin";
import { publicProfile } from "@/server/public-content/profile";
import { requireVisible } from "@/server/public-content/visibility";
import { Site } from "@/features/site";
import { ProfileHeader, Reputation } from "@/features/profiles/profile-card";
import { ProfileHistory } from "@/features/profiles/history";
import { HireMe } from "@/features/profiles/hire-me";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ userId: string }> };

// Status first: 404/403/500 are decided before any profile content or metadata is produced.
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { userId } = await params;
  const { profile } = requireVisible(await publicProfile(userId));
  const { name, jobTitle } = profile;
  return {
    title: `${name}${jobTitle ? " · " + jobTitle : ""} · ExpertBridge`,
    description: profile.bio.slice(0, 155) || `${name} on ExpertBridge.`,
    alternates: {
      canonical: trustedOrigin(process.env.SITE_ORIGIN) + "/profile/" + userId,
    },
  };
}

// C14: public, guest-safe profile. Viewer-specific actions (own redirect, Hire me) run in the browser.
export default async function Page({ params }: Props) {
  const { userId } = await params;
  const { profile } = requireVisible(await publicProfile(userId));
  return (
    <Site>
      <div className="layout">
        <div className="stack airy">
          <ProfileHeader
            profile={profile}
            action={<HireMe profileId={profile.id} name={profile.name} />}
          />
          <Suspense fallback={<p role="status">Loading…</p>}>
            <ProfileHistory profile={profile} />
          </Suspense>
        </div>
        <Reputation profile={profile} />
      </div>
    </Site>
  );
}

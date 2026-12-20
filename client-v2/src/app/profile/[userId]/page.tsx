import type { Metadata } from "next";
import { Suspense } from "react";
import { Icon } from "@/design-system/identity";
import { trustedOrigin } from "@/contracts/origin";
import { publicProfile } from "@/server/public-content/profile";
import { Site } from "@/features/site";
import { ProfileHeader, Reputation } from "@/features/profiles/profile-card";
import { ProfileHistory } from "@/features/profiles/history";
import { HireMe } from "@/features/profiles/hire-me";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ userId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { userId } = await params;
  const model = await publicProfile(userId);
  if (model.kind !== "ok")
    return { title: "Profile unavailable · ExpertBridge" };
  const { name, jobTitle } = model.profile;
  return {
    title: `${name}${jobTitle ? " · " + jobTitle : ""} · ExpertBridge`,
    description: model.profile.bio.slice(0, 155) || `${name} on ExpertBridge.`,
    alternates: {
      canonical: trustedOrigin(process.env.SITE_ORIGIN) + "/profile/" + userId,
    },
  };
}

const reasons = {
  denied: "This profile is restricted.",
  limited: "Too many requests. Wait a moment and try again.",
  offline: "Profiles are temporarily unavailable.",
  invalid: "We couldn’t read this profile.",
};

// C14: public, guest-safe profile. Viewer-specific actions (own redirect, Hire me) run in the browser.
export default async function Page({ params }: Props) {
  const { userId } = await params;
  const model = await publicProfile(userId);
  if (model.kind !== "ok")
    return (
      <Site>
        <section className="stack card">
          <Icon name="circle-alert" />
          <h1>Profile unavailable</h1>
          <p>{reasons[model.kind]}</p>
          <a className="action" href={"/profile/" + userId}>
            Try again
          </a>
        </section>
      </Site>
    );
  const { profile } = model;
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

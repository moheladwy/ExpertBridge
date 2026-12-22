import Link from "next/link";
import type { ReactNode } from "react";
import { Icon } from "@/design-system/identity";
import type { PublicProfile } from "@/contracts/profile";
import { Avatar } from "./avatar";

/** Shared C13/C14 header, stats and reputation; safe to render on the server. */
export function ProfileHeader({
  profile,
  action,
}: {
  profile: PublicProfile;
  action?: ReactNode;
}) {
  return (
    <section className="stack card" aria-labelledby="profile-name">
      <div className="between">
        <Avatar
          className="avatar eb-avatar-lg"
          photo={profile.photo}
          initials={profile.initials}
          size={72}
        />
        {action}
      </div>
      <div className="stack snug">
        <h1 id="profile-name">
          <bdi>{profile.name}</bdi>
        </h1>
        {profile.jobTitle && <p className="muted">{profile.jobTitle}</p>}
        {profile.username && (
          <small className="mono">@{profile.username}</small>
        )}
      </div>
      {profile.bio && (
        <p className="eb-prose" dir="auto">
          {profile.bio}
        </p>
      )}
      <dl className="eb-stats eb-stats-5">
        {[
          [profile.questions, "Questions"],
          [profile.answers, "Answers"],
          [profile.upvotes, "Question upvotes"],
          [profile.downvotes, "Question downvotes"],
          [profile.answerScore, "Answer score"],
        ].map(([n, label]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd className="mono">{n}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function Reputation({ profile }: { profile: PublicProfile }) {
  return (
    <aside className="stack airy">
      <section className="stack card">
        <h2 className="eb-h3">Reputation</h2>
        <p>
          <b className="mono">{profile.reputation}</b> points
        </p>
        <p>
          {profile.ratingCount ? (
            <>
              <b className="mono">{profile.rating.toFixed(1)} / 5</b> from{" "}
              {profile.ratingCount}{" "}
              {profile.ratingCount === 1 ? "review" : "reviews"}
            </>
          ) : (
            <span className="muted">No reviews yet.</span>
          )}
        </p>
        {profile.skills.length > 0 && (
          <ul className="chips" aria-label="Skills">
            {profile.skills.slice(0, 8).map((s) => (
              <li className="chip" key={s}>
                {s}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="stack card">
        <h2 className="eb-h3">People to meet</h2>
        <Link className="action" href="/search/u">
          <Icon name="search" />
          Find more experts
        </Link>
      </section>
    </aside>
  );
}

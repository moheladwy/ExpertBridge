import Link from "next/link";
import { Icon, type IconName } from "@/design-system/identity";

const features: {
  icon: IconName;
  title: string;
  body: string;
  href: string;
  action: string;
}[] = [
  {
    icon: "message-square",
    title: "Ask the community",
    body: "Get practical answers from people who have done the work.",
    href: "/home",
    action: "Browse questions",
  },
  {
    icon: "users",
    title: "Choose an expert",
    body: "Compare skills, past answers and ratings as a worker or a hirer.",
    href: "/search/u",
    action: "See profiles",
  },
  {
    icon: "briefcase-business",
    title: "Agree on the work",
    body: "Review applications, discuss the details and approve completed work.",
    href: "/jobs",
    action: "Explore jobs",
  },
];

export function FeatureTrio() {
  return (
    <div className="trio">
      {features.map((f) => (
        <section className="stack card" key={f.title}>
          <Icon name={f.icon} />
          <div className="stack snug">
            <h2 className="eb-h3">{f.title}</h2>
            <p className="muted">{f.body}</p>
          </div>
          <Link className="topic" href={f.href}>
            <Icon name="arrow-right" />
            {f.action}
          </Link>
        </section>
      ))}
    </div>
  );
}

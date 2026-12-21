import type { Metadata } from "next";
import Link from "next/link";
import { Icon } from "@/design-system/identity";
import { Site } from "@/features/site";
import { OakPlate } from "@/features/art";
import { FeatureTrio } from "@/features/feature-trio";

// The approved support channel from the legacy About page (AboutUsePage).
const supportEmail = "support@expertbridge.com";

export const metadata: Metadata = {
  title: "About | ExpertBridge",
  description:
    "Learn about ExpertBridge and its community of people who hire and deliver work.",
};

export default function AboutUs() {
  return (
    <Site>
      <div className="stack airy">
        <section className="hero cover" aria-labelledby="about-title">
          <div className="stack airy">
            <span className="mono upper">About ExpertBridge</span>
            <h1 id="about-title">A place for both sides of the job.</h1>
            <p>
              Ask for advice, find someone for the work, or share what you know.
              One profile lets you hire and be hired.
            </p>
            <div className="actions">
              <Link className="btn" href="/home">
                <Icon name="search" />
                Visit the community
              </Link>
              <Link className="action" href="/signup">
                <Icon name="arrow-right" />
                Join ExpertBridge
              </Link>
            </div>
          </div>
          <OakPlate />
        </section>
        <FeatureTrio />
        <section className="stack card" aria-labelledby="values">
          <h2 id="values">What matters here</h2>
          <p>
            Trust starts with visible work. Separate ratings for hiring and
            delivering help people decide who to work with. Recommendations use
            your interests, while automated moderation helps flag content for
            review.
          </p>
          <Link className="action eb-center" href="/privacy-policy">
            Read the privacy policy
          </Link>
        </section>
        <section className="stack card" aria-labelledby="contact">
          <h2 id="contact">Contact support</h2>
          <p>
            Questions about your account, a project or anything on ExpertBridge?
            Email the support team and we will get back to you.
          </p>
          <a
            className="action eb-center"
            href={"mailto:" + supportEmail}
            aria-label={"Email support at " + supportEmail}
          >
            <Icon name="mail" />
            {supportEmail}
          </a>
        </section>
      </div>
    </Site>
  );
}

import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Site } from "@/features/site";

export const metadata: Metadata = {
  title: "Privacy Policy | ExpertBridge",
  description:
    "How ExpertBridge collects, uses, shares and protects your personal information.",
};

// Copy preserved verbatim from the legacy policy (effective 3 July 2025). Anchors match the Span frame.
const sections: { title: string; body: ReactNode }[] = [
  {
    title: "Introduction",
    body: (
      <>
        <p>
          Welcome to <strong>ExpertBridge</strong> (&quot;we,&quot;
          &quot;our,&quot; or &quot;us&quot;). Your privacy is important to us.
          This Privacy Policy explains how we collect, use, disclose, and
          safeguard your personal information when you use our platform,
          available via web and mobile (&quot;the Platform&quot;), and your
          rights regarding that information.
        </p>
        <p>
          By using ExpertBridge, you agree to the practices described in this
          Privacy Policy. If you do not agree, please do not use the Platform.
        </p>
      </>
    ),
  },
  {
    title: "Information We Collect",
    body: (
      <>
        <h3>A. Information You Provide</h3>
        <ul>
          <li>
            Account Information: Name, email, phone number, location, password.
          </li>
          <li>
            Profile Data: Biography, profile picture, tags (skills), work
            history, education, certifications.
          </li>
          <li>
            Job Postings and Responses: Job descriptions, location, budget,
            answers, comments.
          </li>
          <li>
            Media Content: Photos, videos, documents uploaded with posts or in
            chat.
          </li>
          <li>
            Reviews &amp; Ratings: Feedback you provide or receive after job
            completion.
          </li>
        </ul>
        <h3>B. Automatically Collected Information</h3>
        <ul>
          <li>
            Device Information: IP address, browser type, operating system,
            device identifiers.
          </li>
          <li>
            Usage Data: Time spent, pages visited, features used, interaction
            logs.
          </li>
          <li>
            Cookies &amp; Tracking Technologies: Session identifiers,
            preferences, authentication tokens.
          </li>
        </ul>
        <h3>C. Information from Third Parties</h3>
        <p>
          If you sign in or link your account with services like Google or
          Facebook, we may receive associated information (with your consent).
        </p>
      </>
    ),
  },
  {
    title: "How We Use Your Information",
    body: (
      <ul>
        <li>Operate, maintain, and improve the Platform.</li>
        <li>Facilitate job posting, search, communication, and hiring.</li>
        <li>
          Power AI-based features like content moderation, post recommendations,
          and tagging.
        </li>
        <li>
          Monitor user behavior for abuse prevention, fraud detection, and trust
          &amp; safety.
        </li>
        <li>
          Notify you of messages, opportunities, changes to the platform, or
          legal updates.
        </li>
        <li>Personalize your feed and search results.</li>
        <li>
          Generate aggregated, anonymized analytics for product development.
        </li>
      </ul>
    ),
  },
  {
    title: "Sharing Your Information",
    body: (
      <>
        <h3>A. With Other Users</h3>
        <p>
          Your profile, job posts, comments, ratings, and media may be visible
          to others as part of the Platform&apos;s functionality.
        </p>
        <h3>B. With Service Providers</h3>
        <p>
          Hosting providers, analytics tools, customer support, payment
          processors, and AI moderation services.
        </p>
        <h3>C. Legal and Safety Obligations</h3>
        <p>
          To comply with applicable laws or protect the safety and rights of
          users or the public.
        </p>
        <h3>D. Business Transfers</h3>
        <p>
          If we undergo a merger, acquisition, or sale, your data may be part of
          the transferred assets.
        </p>
      </>
    ),
  },
  {
    title: "Data Retention",
    body: (
      <p>
        We retain your personal information as long as necessary for service
        provision, legal compliance, and dispute resolution. You may request
        deletion under{" "}
        <a className="link" href="#sec8">
          Section 8
        </a>
        .
      </p>
    ),
  },
  {
    title: "Cookies and Tracking",
    body: (
      <p>
        We use cookies for authentication, preferences, and analytics. You can
        manage cookies in your browser settings.
      </p>
    ),
  },
  {
    title: "AI and Automated Processing",
    body: (
      <p>
        ExpertBridge uses AI to recommend content, tag posts, and moderate
        content. We regularly audit these systems for fairness and accuracy.
      </p>
    ),
  },
  {
    title: "Your Rights and Choices",
    body: (
      <p>
        Depending on your location, you may have rights including access,
        correction, deletion, objection, and portability. To exercise these
        rights, email us at{" "}
        <a className="link" href="mailto:privacy@expertbridge.com">
          <strong>privacy@expertbridge.com</strong>
        </a>
        .
      </p>
    ),
  },
  {
    title: "Security",
    body: (
      <p>
        We use encryption, access control, and monitoring to protect your
        information, though no method is 100% secure.
      </p>
    ),
  },
  {
    title: "Children's Privacy",
    body: (
      <p>
        ExpertBridge is not intended for those under 18. We do not knowingly
        collect data from minors.
      </p>
    ),
  },
  {
    title: "International Transfers",
    body: (
      <p>
        Your data may be processed in jurisdictions outside your own. We
        implement safeguards to protect it.
      </p>
    ),
  },
  {
    title: "Changes to This Policy",
    body: (
      <p>
        We may update this policy. Material changes will be communicated via
        email or in-app notices.
      </p>
    ),
  },
  {
    title: "Contact Us",
    body: (
      <p>
        For any questions or concerns, contact:
        <br />
        <strong>ExpertBridge Team</strong>
        <br />
        Email:{" "}
        <a className="link" href="mailto:privacy@expertbridge.com">
          <strong>privacy@expertbridge.com</strong>
        </a>
        <br />
        Address: Cairo, Egypt
      </p>
    ),
  },
];

export default function PrivacyPolicy() {
  return (
    <Site>
      <div className="layout">
        <article className="card policy" aria-labelledby="policy-title">
          <h1 id="policy-title">Privacy Policy</h1>
          <p>Effective Date: July 3rd, 2025</p>
          <p>Last Updated: July 3rd, 2025</p>
          {sections.map((section, i) => (
            <section key={section.title} aria-labelledby={`sec${i + 1}`}>
              <h2 id={`sec${i + 1}`}>
                {i + 1}. {section.title}
              </h2>
              {section.body}
            </section>
          ))}
        </article>
        <aside className="stack airy eb-sticky">
          <nav className="stack card" aria-labelledby="toc-title">
            <h2 id="toc-title" className="eb-h3">
              On this page
            </h2>
            <ol className="stack snug toc eb-toc">
              {sections.map((section, i) => (
                <li key={section.title}>
                  <a className="action" href={`#sec${i + 1}`}>
                    {i + 1}. {section.title}
                  </a>
                </li>
              ))}
            </ol>
          </nav>
        </aside>
      </div>
    </Site>
  );
}

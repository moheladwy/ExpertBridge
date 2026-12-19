import type { Metadata } from "next";
import { Shell } from "@/features/shell";
import "./about.css";

export const metadata: Metadata = {
  title: "About | ExpertBridge",
  description: "Learn about ExpertBridge and its community of people who hire and deliver work.",
};

export default function AboutUs() {
  return (
    <Shell items={[]}>
      <article className="about-page">
        <header className="about-intro">
          <p className="kicker">About ExpertBridge</p>
          <h1>A place for both sides of the job.</h1>
          <p>Ask for advice, find someone for the work, or share what you know. One profile lets you hire and be hired.</p>
        </header>
        <section className="about-steps" aria-label="How ExpertBridge works">
          <div><h2>Ask the community</h2><p>Get practical answers from people who have done the work.</p></div>
          <div><h2>Choose an expert</h2><p>Compare skills, past answers and ratings as a worker or a hirer.</p></div>
          <div><h2>Agree on the work</h2><p>Review applications, discuss the details and approve completed work.</p></div>
        </section>
        <section className="about-values">
          <h2>What matters here</h2>
          <p>Trust starts with visible work. Separate ratings for hiring and delivering help people decide who to work with. Recommendations use your interests, while automated moderation helps flag content for review.</p>
        </section>
      </article>
    </Shell>
  );
}

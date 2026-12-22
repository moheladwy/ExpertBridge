import type { Metadata } from "next";
import { Site } from "@/features/site";
import { InterestsPanel } from "@/features/account/interests";

export const metadata: Metadata = {
  title: "Choose your interests | ExpertBridge",
  robots: { index: false, follow: false },
};

export default function Page() {
  return (
    <Site>
      <section className="card eb-onboarding">
        <InterestsPanel />
      </section>
    </Site>
  );
}

import type { Metadata } from "next";
import { Site } from "@/features/site";
import { AuthFrame } from "@/features/account/frame";
import { SignupForm } from "@/features/account/signup";

export const metadata: Metadata = {
  title: "Create your account | ExpertBridge",
  description:
    "Join ExpertBridge to ask the community, hire experts and get hired.",
  robots: { index: false, follow: true },
};

export default function Page() {
  return (
    <Site>
      <AuthFrame>
        <SignupForm />
      </AuthFrame>
    </Site>
  );
}

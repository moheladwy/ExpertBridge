import type { Metadata } from "next";
import { Site } from "@/features/site";
import { AuthFrame } from "@/features/account/frame";
import { VerifyPanel } from "@/features/account/verify";

export const metadata: Metadata = {
  title: "Verify your email | ExpertBridge",
  description:
    "Confirm your email address to finish setting up your ExpertBridge account.",
  robots: { index: false, follow: true },
};

export default function Page() {
  return (
    <Site>
      <AuthFrame>
        <VerifyPanel />
      </AuthFrame>
    </Site>
  );
}

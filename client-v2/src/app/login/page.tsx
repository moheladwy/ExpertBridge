import type { Metadata } from "next";
import { Site } from "@/features/site";
import { AuthFrame } from "@/features/account/frame";
import { LoginForm } from "@/features/account/login";

export const metadata: Metadata = {
  title: "Sign in | ExpertBridge",
  description:
    "Sign in to ExpertBridge to ask questions, hire experts and manage your work.",
  robots: { index: false, follow: true },
};

export default function Page() {
  return (
    <Site>
      <AuthFrame>
        <LoginForm />
      </AuthFrame>
    </Site>
  );
}

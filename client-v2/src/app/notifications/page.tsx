import type { Metadata } from "next";
import { Site } from "@/features/site";
import { Notifications } from "@/features/notifications";

export const metadata: Metadata = {
  title: "Notifications | ExpertBridge",
  robots: { index: false, follow: false },
};

export default function Page() {
  return (
    <Site>
      <Notifications />
    </Site>
  );
}

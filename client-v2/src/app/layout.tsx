import "../design-system/base.css";
import "../design-system/controls.css";
import "../design-system/navigation.css";
import "../design-system/records.css";
import "./product.css";
import { fontVariables } from "../design-system/fonts";
import type { ReactNode } from "react";
import { AccessProvider } from "@/features/access";
import { EntityScope } from "@/features/entities";
export const metadata = {
  title: "ExpertBridge",
  robots: { index: false, follow: false },
};
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={fontVariables} suppressHydrationWarning>
      <head>
        {/* The theme must be applied before first paint, not only before hydration. */}
        <script src="/span/theme-boot.js" async blocking="render" />
      </head>
      <body>
        <AccessProvider>
          <EntityScope>{children}</EntityScope>
        </AccessProvider>
      </body>
    </html>
  );
}

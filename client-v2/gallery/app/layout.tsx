import "../../src/design-system/base.css";
import "../../src/design-system/controls.css";
import "../../src/design-system/navigation.css";
import "../../src/design-system/records.css";
import "./studio.css";
import { fontVariables } from "../../src/design-system/fonts";
import type { ReactNode } from "react";
export const metadata = {
  title: "Span · ExpertBridge design library",
  robots: { index: false, follow: false },
};
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={fontVariables} suppressHydrationWarning>
      <head>
        {/* The theme must be applied before first paint, not only before hydration. */}
        <script src="/span/theme-boot.js" async blocking="render" />
      </head>
      <body>{children}</body>
    </html>
  );
}

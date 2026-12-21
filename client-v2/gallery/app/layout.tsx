import "../../src/design-system/base.css";
import "../../src/design-system/controls.css";
import "../../src/design-system/navigation.css";
import "../../src/design-system/records.css";
import "./studio.css";
import { fontVariables } from "../../src/design-system/fonts";
import type { ReactNode } from "react";
const themeBoot = `(()=>{let mode='system';try{mode=localStorage.getItem('span.theme')||mode}catch{}document.documentElement.classList.toggle('dark',mode==='dark'||(mode!=='light'&&matchMedia('(prefers-color-scheme: dark)').matches))})()`;
export const metadata = {
  title: "Span · ExpertBridge design library",
  robots: { index: false, follow: false },
};
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={fontVariables} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeBoot }} />
      </head>
      <body>{children}</body>
    </html>
  );
}

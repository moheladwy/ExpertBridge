import "../design-system/base.css";
import "../design-system/controls.css";
import "../design-system/navigation.css";
import "../design-system/records.css";
import "./product.css";
import { fontVariables } from "../design-system/fonts";
import type { ReactNode } from "react";
import { AccessProvider } from "@/features/access";
const themeBoot = `(()=>{let mode='system';try{mode=localStorage.getItem('span.theme')||mode}catch{}document.documentElement.classList.toggle('dark',mode==='dark'||(mode!=='light'&&matchMedia('(prefers-color-scheme: dark)').matches))})()`;
export const metadata = {
  title: "ExpertBridge",
  robots: { index: false, follow: false },
};
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={fontVariables} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeBoot }} />
      </head>
      <body>
        <AccessProvider>{children}</AccessProvider>
      </body>
    </html>
  );
}

import Link from "next/link";
import type { ReactNode } from "react";
import { SiteHeader } from "./site-header";
import "./site.css";

/** Client route chrome from the Span frames: top bar, centred content and footer. */
export function Site({ children }: { children: ReactNode }) {
  return (
    <div className="eb-site">
      <a className="eb-skip" href="#main">
        Skip to content
      </a>
      <SiteHeader />
      <main className="wrap content" id="main" tabIndex={-1}>
        {children}
        <footer className="foot">
          <span className="small muted">ExpertBridge</span>
          <nav className="actions" aria-label="Footer">
            <Link className="tool" href="/AboutUs">
              About us
            </Link>
            <Link className="tool" href="/privacy-policy">
              Privacy policy
            </Link>
          </nav>
        </footer>
      </main>
    </div>
  );
}

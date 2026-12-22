import type { ReactNode } from "react";
import { OakPlate } from "../art";

/** C24–C26 two-panel frame: brand panel (hidden on phones) and the form card. */
export function AuthFrame({ children }: { children: ReactNode }) {
  return (
    <div className="auth">
      <div className="hero">
        <div className="stack airy">
          <span className="mono upper">From the workshop</span>
          <p className="eb-display" aria-hidden="true">
            Every project starts with a question.
          </p>
        </div>
        <OakPlate label="" />
        <p className="lead" aria-hidden="true">
          “How do I keep oak shelves from sagging?”
        </p>
      </div>
      <div className="form stack airy">{children}</div>
    </div>
  );
}

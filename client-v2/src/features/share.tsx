"use client";
import { useState } from "react";
import { Icon } from "@/design-system/identity";
import { Button } from "@/design-system/controls";
export function Share({ url }: { url: string }) {
  const [state, set] = useState<"ready" | "copied" | "manual">("ready");
  return (
    <div className="share">
      <Button
        variant="secondary"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(url);
            set("copied");
          } catch {
            set("manual");
          }
        }}
      >
        <Icon name="link-2" />
        Copy link
      </Button>
      <span role="status">
        {state === "copied" ? (
          "Link copied"
        ) : state === "manual" ? (
          <label>
            Copy this link
            <input readOnly value={url} onFocus={(e) => e.target.select()} />
          </label>
        ) : null}
      </span>
    </div>
  );
}
/** Compact Span "Share" tool for cards: native share sheet when available, else copy. */
export function ShareTool({
  url: href,
  title,
}: {
  url: string;
  title?: string;
}) {
  const [state, set] = useState<"ready" | "copied" | "manual">("ready");
  // Relative links resolve against the current site only when used, never during rendering.
  const [url, setUrl] = useState(href);
  return (
    <span className="eb-share">
      <button
        type="button"
        className="tool"
        onClick={async () => {
          const url = new URL(href, location.origin).href;
          setUrl(url);
          try {
            if (navigator.share && matchMedia("(pointer: coarse)").matches) {
              await navigator.share({ url, title });
              return;
            }
            await navigator.clipboard.writeText(url);
            set("copied");
          } catch (error) {
            if ((error as Error)?.name !== "AbortError") set("manual");
          }
        }}
      >
        <Icon name="share-2" />
        Share
      </button>
      <span role="status" className="small">
        {state === "copied" ? (
          "Link copied"
        ) : state === "manual" ? (
          <label>
            Copy this link
            <input readOnly value={url} onFocus={(e) => e.target.select()} />
          </label>
        ) : null}
      </span>
    </span>
  );
}

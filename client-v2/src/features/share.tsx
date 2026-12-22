"use client";
import { asyncEvent } from "@/features/async-event";
import { useState } from "react";
import { Icon } from "@/design-system/identity";
import { Button } from "@/design-system/controls";
export function Share({ url }: { url: string }) {
  const [state, set] = useState<"ready" | "copied" | "manual">("ready");
  return (
    <div className="share">
      <Button
        variant="secondary"
        onClick={asyncEvent(async () => {
          try {
            await navigator.clipboard.writeText(url);
            set("copied");
          } catch {
            set("manual");
          }
        })}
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
            <input
              readOnly
              value={url}
              onFocus={(e) => {
                e.target.select();
              }}
            />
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
        onClick={asyncEvent(async () => {
          const url = new URL(href, location.origin).href;
          setUrl(url);
          try {
            if (
              typeof navigator.share === "function" &&
              matchMedia("(pointer: coarse)").matches
            ) {
              await navigator.share({ url, title });
              return;
            }
            await navigator.clipboard.writeText(url);
            set("copied");
          } catch (error) {
            const aborted =
              error !== null &&
              typeof error === "object" &&
              "name" in error &&
              error.name === "AbortError";
            if (!aborted) set("manual");
          }
        })}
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
            <input
              readOnly
              value={url}
              onFocus={(e) => {
                e.target.select();
              }}
            />
          </label>
        ) : null}
      </span>
    </span>
  );
}

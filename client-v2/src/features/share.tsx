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

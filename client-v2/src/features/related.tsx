"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { trustedOrigin } from "@/contracts/origin";
import {
  projectRelated,
  relatedPath,
  type RelatedItem,
  type RelatedKind,
} from "@/contracts/related";
import { useAccess } from "./access";

const titles = new Map(
  Object.entries({
    "similar-posts": "Similar questions",
    "similar-jobs": "Similar jobs",
    "suggested-posts": "Suggested questions",
    "suggested-jobs": "Suggested jobs",
    "suggested-experts": "Suggested experts",
    "top-experts": "Top experts",
  } satisfies Record<RelatedKind, string>),
);

/** Optional discovery panel; personalised for members, anonymous for guests, hidden when empty or failing. */
export function Related({ kind, id }: { kind: RelatedKind; id?: string }) {
  const access = useAccess();
  const session = access.kind === "ready" ? access.session : null;
  const ready = access.kind !== "checking";
  const [items, setItems] = useState<RelatedItem[] | null>(null);
  useEffect(() => {
    const path = relatedPath(kind, id);
    if (!ready || !path) return;
    let live = true;
    import("@/browser/api")
      .then(async ({ apiRequest, json }) =>
        projectRelated(
          kind,
          await json(
            await apiRequest(
              session,
              trustedOrigin(process.env.NEXT_PUBLIC_API_URL),
              "GET",
              path,
              {},
            ),
          ),
          id,
        ),
      )
      .then((rows) => {
        if (live) setItems(rows);
      })
      .catch(() => {
        if (live) setItems([]);
      });
    return () => {
      live = false;
    };
  }, [kind, id, ready, session]);
  if (!items?.length) return null;
  const title = titles.get(kind);
  return (
    <section className="stack card" aria-label={title}>
      <h2 className="eb-h3">{title}</h2>
      {items.map((item) => (
        <div className="stack snug divide" key={item.id}>
          <Link className="topic" href={item.href} dir="auto">
            {item.title}
          </Link>
          {item.meta && (
            <small dir="auto">
              <bdi>{item.meta}</bdi>
            </small>
          )}
        </div>
      ))}
    </section>
  );
}

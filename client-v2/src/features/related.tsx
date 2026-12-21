"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { trustedOrigin } from "@/contracts/origin";
import type { RelatedItem, RelatedKind } from "@/contracts/related";
import { useAccess } from "./access";
import { When } from "./posts/post-card";
import { visibilityMark, vouch } from "@/browser/visibility";
import { asidePriority, ProofNotice, useProven } from "./visibility";

// Job discovery reads are broader than public visibility; post ones apply it (#413 K5).
const gated = (kind: RelatedKind) =>
  kind.endsWith("-jobs") ? "job" : kind.endsWith("-posts") ? "post" : null;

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
const empties = new Map(
  Object.entries({
    "similar-posts": "No similar questions yet.",
    "similar-jobs": "No similar jobs yet.",
    "suggested-posts": "No suggested questions yet.",
    "suggested-jobs": "No suggested jobs yet.",
    "suggested-experts": "No suggested experts yet.",
    "top-experts": "No experts to show yet.",
  } satisfies Record<RelatedKind, string>),
);

type State =
  | { kind: "loading" }
  // `since`: when this attempt's read started; only proofs requested for it count (#413 L1).
  | { kind: "ready"; items: RelatedItem[]; since?: number }
  | { kind: "failed" };

function Item({ item }: { item: RelatedItem }) {
  const facts = [
    item.by && (item.reputation === null ? "by " + item.by : item.by),
    item.meta,
    item.reputation !== null &&
      `${item.reputation.toLocaleString("en")} reputation`,
    item.match !== null && `${item.match}% match`,
  ].filter(Boolean);
  return (
    <div className="stack snug divide">
      <Link className="topic" href={item.href} dir="auto">
        {item.title}
      </Link>
      {(facts.length > 0 || item.createdAt) && (
        <small dir="auto">
          <bdi>{facts.join(" · ")}</bdi>
          {item.createdAt && (
            <>
              {facts.length > 0 && " · "}
              <When iso={item.createdAt} />
            </>
          )}
        </small>
      )}
    </div>
  );
}

/**
 * Optional discovery panel: personalised for members, anonymous for guests. It loads after the
 * main document and shows its own loading, empty and retryable failure states.
 */
export function Related({ kind, id }: { kind: RelatedKind; id?: string }) {
  const access = useAccess();
  const session = access.kind === "ready" ? access.session : null;
  const ready = access.kind !== "checking";
  // Results belong to one viewer generation; a new session starts from loading.
  const viewer = session?.key ?? (ready ? "guest" : "");
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; state: State } | null>(
    null,
  );
  const key = `${viewer}|${kind}|${id ?? ""}|${attempt}`;
  useEffect(() => {
    if (!ready) return;
    let live = true;
    const since = visibilityMark();
    import("@/browser/related")
      .then(({ loadRelated }) =>
        loadRelated(
          session,
          trustedOrigin(process.env.NEXT_PUBLIC_API_URL),
          kind,
          id,
        ),
      )
      .then((items) => {
        if (gated(kind) === "post")
          vouch(
            "post",
            items.map((i) => i.id),
            since,
          );
        if (live) setResult({ key, state: { kind: "ready", items, since } });
      })
      .catch(() => {
        if (live) setResult({ key, state: { kind: "failed" } });
      });
    return () => {
      live = false;
    };
  }, [key, kind, id, ready, session]);
  const loaded: State =
    result?.key === key ? result.state : { kind: "loading" };
  // Side panels are checked after the page's main list (features/visibility asidePriority).
  const proven = useProven(
    gated(kind) ?? "job",
    gated(kind) && loaded.kind === "ready" ? loaded.items.map((i) => i.id) : [],
    {
      since: loaded.kind === "ready" ? loaded.since : undefined,
      priority: asidePriority,
    },
  );
  const state: State =
    loaded.kind === "ready" && gated(kind)
      ? proven.pending
        ? { kind: "loading" }
        : {
            kind: "ready",
            items: loaded.items.filter((i) => proven.visible.includes(i.id)),
          }
      : loaded;
  const title = titles.get(kind);
  return (
    <section
      className="stack card"
      aria-label={title}
      aria-busy={state.kind === "loading" || undefined}
    >
      <h2 className="eb-h3">{title}</h2>
      {state.kind === "loading" ? (
        <p role="status" className="small muted">
          Loading…
        </p>
      ) : state.kind === "failed" ? (
        <div className="stack snug">
          <p role="status" className="small muted">
            This list could not load.
          </p>
          <button
            type="button"
            className="btn outline"
            onClick={() => {
              setAttempt((n) => n + 1);
            }}
          >
            Try again
          </button>
        </div>
      ) : state.items.length === 0 ? (
        <p className="small muted">{empties.get(kind)}</p>
      ) : (
        state.items.map((item) => <Item key={item.id} item={item} />)
      )}
      <ProofNotice proven={proven} one="item" many="items" />
    </section>
  );
}

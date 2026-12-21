"use client";
import {
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Icon } from "@/design-system/identity";
import {
  claimDocument,
  documentClaimed,
  proofOf,
  proveVisible,
  subscribeVisibility,
  visibilityMark,
  visibilityVersion,
  type Verdict,
  type Visible,
} from "@/browser/visibility";
import { useViewer } from "./entities";

export type Proven = {
  /** True only after an affirmative proof that started after this surface mounted. */
  has: (id: string) => boolean;
  verdict: (id: string) => Verdict | "pending";
  /** Some item has no answer yet. */
  pending: boolean;
  /** Items whose check failed (throttled, offline, unreadable); they stay hidden. */
  unknown: number;
  retry: () => void;
};

const zero = () => 0;

/**
 * The one visibility gate for every list of posts or jobs (feeds, search, discovery) and for
 * restored detail documents. Items are withheld until proven; cached rows are re-proven on every
 * mount; denied, missing and unconfirmed items never render.
 */
export function useProven(kind: Visible, ids: readonly string[]): Proven {
  const { api } = useViewer();
  // 0 during the server render: nothing is proven there, lists load in the browser.
  const [mark] = useState(() =>
    typeof window === "undefined" ? 0 : visibilityMark(),
  );
  useSyncExternalStore(subscribeVisibility, visibilityVersion, zero);
  const list = ids.join(",");
  useEffect(() => {
    if (!mark || !list) return;
    for (const id of list.split(","))
      if (proofOf(kind, id, mark) === null)
        void proveVisible(kind, id, api, { since: mark });
  }, [kind, list, mark, api]);
  const verdict = (id: string) =>
    (mark && proofOf(kind, id, mark)) || "pending";
  const verdicts = ids.map(verdict);
  const unknown = ids.filter((_, i) => verdicts[i] === "unknown");
  return {
    has: (id) => verdict(id) === "visible",
    verdict,
    pending: verdicts.includes("pending"),
    unknown: unknown.length,
    retry: () => {
      for (const id of unknown)
        void proveVisible(kind, id, api, { since: mark, fresh: true });
    },
  };
}

/** Shown under a list when some items could not be confirmed as public and are hidden. */
export function ProofNotice({
  proven,
  one,
  many,
}: {
  proven: Proven;
  one: string;
  many: string;
}) {
  if (!proven.unknown) return null;
  return (
    <div className="stack snug" role="status">
      <p className="small muted">
        {proven.unknown === 1
          ? `1 ${one} could not be confirmed as public, so it is hidden.`
          : `${proven.unknown} ${many} could not be confirmed as public, so they are hidden.`}
      </p>
      <button type="button" className="btn outline" onClick={proven.retry}>
        Try again
      </button>
    </div>
  );
}

const nouns = { post: "Post", job: "Job" } as const;

type Gate = {
  kind: Visible;
  id: string;
  token: string;
  self: string;
  children: ReactNode;
};

/**
 * A server-rendered post or job document. The first mount of its one-time token shows what the
 * server just proved; a restoration of the same payload (soft Back or forward, the router cache)
 * withholds the body and its title until a new anonymous check proves the item is still public.
 * `frame` wraps the withheld view (app/_public/proven-document adds the route chrome).
 */
export function ProofGate({
  kind,
  id,
  token,
  self,
  children,
  frame = (c) => c,
}: Gate & { frame?: (children: ReactNode) => ReactNode }) {
  const [restored] = useState(
    () => typeof window !== "undefined" && documentClaimed(token),
  );
  useEffect(() => {
    claimDocument(token);
  }, [token]);
  const proven = useProven(kind, restored ? [id] : []);
  if (!restored) return <>{children}</>;
  const verdict = proven.verdict(id);
  if (verdict === "visible") return <>{children}</>;
  const noun = nouns[kind];
  return frame(
    <>
      {/* Replaces the cached document title while the body is withheld. */}
      <title>{`${noun} unavailable · ExpertBridge`}</title>
      <section
        className="stack card"
        aria-labelledby="proof-title"
        aria-busy={verdict === "pending" || undefined}
      >
        <Icon name={verdict === "pending" ? "search" : "circle-alert"} />
        <h1 id="proof-title">
          {verdict === "pending"
            ? `Checking this ${kind}…`
            : `${noun} unavailable`}
        </h1>
        <p role="status">
          {verdict === "pending"
            ? `Making sure this ${kind} is still public.`
            : verdict === "missing"
              ? `This ${kind} no longer exists.`
              : verdict === "denied"
                ? `This ${kind} is restricted.`
                : `We couldn’t confirm this ${kind} is still public.`}
        </p>
        {verdict !== "pending" && (
          <div className="actions">
            {verdict === "unknown" && (
              <button type="button" className="btn" onClick={proven.retry}>
                Try again
              </button>
            )}
            <a className="action" href={kind === "post" ? "/home" : "/jobs"}>
              {kind === "post" ? "Back to the community" : "Browse jobs"}
            </a>
            {verdict === "unknown" && (
              // A full document request re-runs the server check and its status.
              <a className="btn outline" href={self}>
                Reload
              </a>
            )}
          </div>
        )}
      </section>
    </>,
  );
}

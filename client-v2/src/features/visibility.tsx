"use client";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Icon } from "@/design-system/identity";
import {
  claimDocument,
  documentClaimed,
  historyTraversal,
  proofOf,
  proofPause,
  proveVisible,
  releaseProofs,
  settledProof,
  subscribeVisibility,
  visibilityMark,
  visibilityVersion,
  type ProofOwner,
  type Verdict,
  type Visible,
} from "@/browser/visibility";
import { useEntityStore, useStoreState, useViewer } from "./entities";

/** Rows a list shows per step: about one viewport of cards. */
export const proofPage = 10;
/** Rows proven ahead of the shown ones, so the next step usually shows at once. */
export const proofLookahead = 5;
/** Side panels are proven after the main list of the same page. */
export const asidePriority = 1000;

export type Proven = {
  /** The surface's mark (0 during the server render). */
  mark: number;
  /** True only after an affirmative proof that started at or after this surface's mark. */
  has: (id: string) => boolean;
  verdict: (id: string) => Verdict | "pending";
  /**
   * The ids to render now, in order: proven ones among the shown rows, up to the first that has
   * no answer yet, so a late answer never inserts a row above what the reader already sees.
   */
  visible: string[];
  /** Some shown row has no answer yet. */
  pending: boolean;
  /** Rows beyond the shown ones remain (offer "Show more"). */
  more: boolean;
  /** Shown rows whose check failed (throttled, offline, unreadable); they stay hidden. */
  unknown: number;
  /** When checking resumes after the server asked to wait (epoch ms), else 0. */
  waiting: number;
  /** Check the unconfirmed rows again (queued until any requested wait has passed). */
  retry: () => void;
  /** Check one item again, whatever its last answer. */
  check: (id: string) => void;
};

type Options = {
  /**
   * The surface's mark: when its result attempt started (a search, filter, retry or panel read).
   * Defaults to the mount, so a restored or remounted list proves its cached rows again.
   */
  since?: number;
  /** How many leading ids may render; proofs cover these plus a small lookahead. */
  show?: number;
  /** Queue order: lower first. Each row adds its index, so rows on screen precede the lookahead. */
  priority?: number;
  /** False: observe answers without requesting checks (a server-proven document). */
  request?: boolean;
};

const zero = () => 0;

/**
 * The one visibility gate for every list of posts or jobs (feeds, search, discovery, showcase)
 * and for detail documents. Rows are withheld until proven for this attempt; denied, missing and
 * unconfirmed rows never render; only the shown rows and a small lookahead are checked, in order.
 * A new attempt (or unmount) cancels the checks only the previous one still needed.
 */
export function useProven(
  kind: Visible,
  ids: readonly string[],
  { since, show = ids.length, priority = 0, request = true }: Options = {},
): Proven {
  const { api } = useViewer();
  // 0 during the server render: nothing is proven there, lists load in the browser.
  const [mounted] = useState(() =>
    typeof window === "undefined" ? 0 : visibilityMark(),
  );
  const mark = since ?? mounted;
  useSyncExternalStore(subscribeVisibility, visibilityVersion, zero);
  const shown = Math.min(ids.length, Math.max(0, show));
  const wanted = ids.slice(0, Math.min(ids.length, shown + proofLookahead));
  const list = wanted.join(",");
  // One owner per attempt: releasing it cancels what only this attempt still needed.
  const owner = useRef<ProofOwner | null>(null);
  useEffect(() => {
    if (!mark) return;
    const mine: ProofOwner = {};
    owner.current = mine;
    return () => {
      if (owner.current === mine) owner.current = null;
      releaseProofs(mine);
    };
  }, [mark, kind, api]);
  useEffect(() => {
    const mine = owner.current;
    if (!mark || !list || !request || !mine) return;
    list.split(",").forEach((id, i) => {
      if (proofOf(kind, id, mark) === null)
        void proveVisible(kind, id, api, {
          since: mark,
          owner: mine,
          priority: priority + i,
        });
    });
  }, [kind, list, mark, api, priority, request]);
  const verdict = (id: string) =>
    (mark && proofOf(kind, id, mark)) || "pending";
  const visible: string[] = [];
  let pending = false;
  for (const id of ids.slice(0, shown)) {
    const v = verdict(id);
    if (v === "pending") {
      pending = true;
      break;
    }
    if (v === "visible") visible.push(id);
  }
  const unknown = wanted.filter((id) => verdict(id) === "unknown");
  const prove = (id: string) => {
    const mine = owner.current;
    if (!mark || !mine) return;
    void proveVisible(kind, id, api, {
      since: mark,
      owner: mine,
      priority,
      fresh: true,
    });
  };
  return {
    mark,
    has: (id) => verdict(id) === "visible",
    verdict,
    visible,
    pending,
    more: ids.length > shown,
    unknown: unknown.length,
    waiting: proofPause(),
    retry: () => {
      for (const id of unknown) prove(id);
    },
    check: prove,
  };
}

/**
 * Rows a server render just proved (a detail document, the landing and side-column showcase).
 * The first mount of the render's one-time token shows them without another read, until a newer
 * definitive answer (for example this viewer's thread read returning 403) withholds one; a
 * transient failure after the server's proof does not. A restored mount (any mount of a token
 * already shown, or any mount while a history traversal renders: soft Back or forward, the
 * router cache) withholds them until a new check proves each one.
 */
export function useServerProven(
  kind: Visible,
  ids: readonly string[],
  token: string,
  priority = 0,
) {
  const [restored] = useState(
    () =>
      typeof window !== "undefined" &&
      (documentClaimed(token) || historyTraversal()),
  );
  useEffect(() => {
    claimDocument(token);
  }, [token]);
  const proven = useProven(kind, ids, { request: restored, priority });
  const verdict = (id: string): Verdict | "pending" => {
    const v = proven.verdict(id);
    if (restored) return v;
    if (v === "denied" || v === "missing") return v;
    // A check again after a denial is pending; otherwise the server's proof stands.
    const before = proven.mark ? settledProof(kind, id, proven.mark) : null;
    if (v === "pending" && (before === "denied" || before === "missing"))
      return "pending";
    return "visible";
  };
  return {
    ...proven,
    restored,
    verdict,
    visible: restored
      ? proven.visible
      : ids.filter((id) => verdict(id) === "visible"),
    pending: restored && proven.pending,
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
  const waiting = proven.waiting > 0 && (proven.pending || proven.unknown > 0);
  if (!proven.unknown && !waiting) return null;
  const said = [
    proven.unknown === 1
      ? `1 ${one} could not be confirmed as public, so it is hidden.`
      : proven.unknown > 1
        ? `${proven.unknown} ${many} could not be confirmed as public, so they are hidden.`
        : "",
    waiting
      ? "ExpertBridge asked us to slow down; checking continues when it allows."
      : "",
  ];
  return (
    <div className="stack snug" role="status">
      <p className="small muted">{said.filter(Boolean).join(" ")}</p>
      {proven.unknown > 0 && (
        <button
          type="button"
          className="btn outline"
          aria-busy={waiting || undefined}
          onClick={proven.retry}
        >
          Try again
        </button>
      )}
    </div>
  );
}

type Gate = {
  kind: Visible;
  id: string;
  token: string;
  self: string;
  children: ReactNode;
};

const Gated = createContext(false);
/** True inside a ProofGate: the gate, not the caller, shows a denial of the document. */
export function useProofGated() {
  return useContext(Gated);
}

/**
 * A server-rendered post or job document. The first mount of its one-time token shows what the
 * server just proved; a newer definitive denial or absence (this viewer's thread read or its read
 * of the item, another surface's check) replaces the whole document (body, title and metadata)
 * in the first commit that knows of it, never inside it. A restoration of the same payload (soft
 * Back or forward, the router cache) withholds the body and its title until a new anonymous check
 * proves the item is still public. `frame` wraps the withheld view (app/_public/proven-document
 * adds the route chrome).
 */
export function ProofGate({
  kind,
  id,
  token,
  self,
  children,
  frame = (c) => c,
}: Gate & { frame?: (children: ReactNode) => ReactNode }) {
  const gate = useServerProven(kind, [id], token);
  // This viewer's own read of the item (features/entities) answering 404 or 403 is newer than the
  // server's proof and as definitive as a thread denial: read here, in the same render, so the
  // document is replaced whole instead of a child printing the denial inside it.
  const store = useEntityStore();
  useStoreState(store);
  const read = store?.snapshot(kind, id)?.status;
  const viewer = read === "missing" || read === "denied" ? read : null;
  const verdict = viewer ?? gate.verdict(id);
  if (verdict === "visible")
    return <Gated.Provider value>{children}</Gated.Provider>;
  const noun = kind === "post" ? "Post" : "Job";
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
            {/* A public check cannot lift this viewer's own 404 or 403 for the item. */}
            {!viewer && (
              <button
                type="button"
                className={verdict === "unknown" ? "btn" : "btn outline"}
                aria-busy={gate.waiting > 0 || undefined}
                onClick={() => {
                  gate.check(id);
                }}
              >
                {verdict === "unknown" ? "Try again" : "Check again"}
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

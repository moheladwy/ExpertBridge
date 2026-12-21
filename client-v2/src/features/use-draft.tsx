"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  draftStore,
  heldStore,
  localBackend,
  type SaveResult,
} from "@/browser/drafts";
import { useDraftScope } from "./access";

export type DraftStatus = SaveResult | "idle";

/**
 * One editor's unsent work for the current owner (see `@/browser/drafts`): versioned, expiring
 * after 24 hours, kept in this tab's memory unless the editor opts in to `persist`, and cleared
 * from memory when the account or login changes. `sensitive` work (offers, applications,
 * messages, profile edits) is kept only for the current session generation: a route retry
 * brings it back, an ambiguous resume (BFCache, lock) or a new sign-in does not. Editors only
 * mount for a resolved member, so the draft is read once, synchronously, when it mounts.
 */
export function useDraft<T>({
  name,
  validate,
  persist = false,
  sensitive = false,
}: {
  name: string;
  /** Must be stable (module level): it is part of the store's identity. */
  validate: (value: unknown) => value is T;
  persist?: boolean;
  sensitive?: boolean;
}) {
  const scope = useDraftScope();
  const { owner } = scope;
  const memory = sensitive ? scope.sensitive : scope.memory;
  const keep = persist && !sensitive;
  const store = useMemo(
    () =>
      owner
        ? draftStore<T>({
            owner,
            name,
            memory,
            persist: keep ? localBackend() : null,
            validate,
          })
        : null,
    [owner, name, memory, keep, validate],
  );
  const [restored] = useState(() => store?.read() ?? null);
  const [status, setStatus] = useState<DraftStatus>("idle");
  return {
    /** The draft found when the editor mounted, or null. */
    restored,
    status,
    /** Where the draft actually went; the UI never claims a save that failed. */
    save(value: T) {
      const result = store?.save(value) ?? "failed";
      setStatus(result);
      return result;
    },
    /** Explicit discard, cancel after confirmation, and cleanup after a successful submit. */
    discard() {
      store?.discard();
      setStatus("idle");
    },
    persist,
  };
}
export type Draft<T = unknown> = ReturnType<typeof useDraft<T>>;

/** Honest copy for where unsent work is; empty when there is nothing worth saying. */
export function draftNote(status: DraftStatus, persist: boolean) {
  if (status === "failed")
    return "We could not keep a draft of this. Copy your text before you leave this page.";
  if (status === "memory" && persist)
    return "This browser did not let us save a draft, so it is kept in this tab only.";
  if (status === "saved") return "Your draft is saved on this device.";
  if (status === "memory") return "Draft kept in this tab.";
  return "";
}

/**
 * The current owner's held objects for one editor (see `heldStore`), such as attachments: kept
 * in this tab's memory for the current session generation across a remount of the editor (a
 * route retry), never persisted, and gone with any new generation, login or account. Null
 * while the owner is unknown, so nothing is held or restored for an unresolved identity.
 */
export function useHeld<T>(name: string) {
  const { owner, sensitive } = useDraftScope();
  return useMemo(
    () => (owner ? heldStore<T>({ owner, name, memory: sensitive }) : null),
    [owner, name, sensitive],
  );
}

/**
 * Ask before the page unloads while unsent work would be lost: text not saved on this device,
 * or attachments (`media`), which are only ever kept in this tab.
 */
export function useLeaveWarning(
  dirty: boolean,
  status: DraftStatus,
  media = false,
) {
  const risky = (dirty && status !== "saved") || media;
  useEffect(() => {
    if (!risky) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("beforeunload", warn);
    };
  }, [risky]);
}

/** Confirmation before unsent changes are thrown away; "Keep editing" is the focused default. */
export function ConfirmDiscard({
  onKeep,
  onDiscard,
  busy = false,
}: {
  onKeep: () => void;
  onDiscard: () => void;
  /** A submit is in flight: what it sends cannot be discarded meanwhile. */
  busy?: boolean;
}) {
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    keep.current?.focus();
  }, []);
  return (
    <div className="stack snug" role="group" aria-label="Discard changes">
      <p>Discard your unsent changes? This cannot be undone.</p>
      <div className="actions">
        <button
          ref={keep}
          type="button"
          className="btn outline"
          onClick={onKeep}
        >
          Keep editing
        </button>
        <button
          type="button"
          className="btn eb-danger"
          disabled={busy}
          onClick={() => {
            if (!busy) onDiscard();
          }}
        >
          Discard changes
        </button>
      </div>
    </div>
  );
}

/** Whether a composer holds attachments (uploaded, uploading or failed) that a cancel would drop. */
export function hasAttachments(files: {
  blocked: string | null;
  media(): unknown[];
}) {
  if (files.blocked !== null) return true;
  try {
    return files.media().length > 0;
  } catch {
    return true;
  }
}

/** The first of `names` with unsent work for the current owner, read once on mount. */
export function useDraftNames<T>(
  names: string[],
  validate: (value: unknown) => value is T,
  persist = false,
) {
  const { owner, memory } = useDraftScope();
  const [found] = useState(() =>
    owner
      ? (names.find(
          (name) =>
            draftStore({
              owner,
              name,
              memory,
              persist: persist ? localBackend() : null,
              validate,
            }).read() !== null,
        ) ?? null)
      : null,
  );
  return found;
}

"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { draftStore, localBackend, type SaveResult } from "@/browser/drafts";
import { useDraftScope } from "./access";

export type DraftStatus = SaveResult | "idle";

/**
 * One editor's unsent work for the current owner (see `@/browser/drafts`): versioned, expiring
 * after 24 hours, kept in this tab's memory unless the editor opts in to `persist`, and cleared
 * from memory when the account changes. Editors only mount for a resolved member, so the
 * draft is read once, synchronously, when the editor mounts.
 */
export function useDraft<T>({
  name,
  validate,
  persist = false,
}: {
  name: string;
  /** Must be stable (module level): it is part of the store's identity. */
  validate: (value: unknown) => value is T;
  persist?: boolean;
}) {
  const { owner, memory } = useDraftScope();
  const store = useMemo(
    () =>
      owner
        ? draftStore<T>({
            owner,
            name,
            memory,
            persist: persist ? localBackend() : null,
            validate,
          })
        : null,
    [owner, name, memory, persist, validate],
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
export type Draft = ReturnType<typeof useDraft>;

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

/** Ask before the page unloads while unsent work would be lost (it is not saved on this device). */
export function useLeaveWarning(dirty: boolean, status: DraftStatus) {
  const risky = dirty && status !== "saved";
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
}: {
  onKeep: () => void;
  onDiscard: () => void;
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
        <button type="button" className="btn eb-danger" onClick={onDiscard}>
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

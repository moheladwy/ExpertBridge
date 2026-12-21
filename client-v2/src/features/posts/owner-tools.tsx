"use client";
import Link from "next/link";
import { useState } from "react";
import { Icon } from "@/design-system/identity";

/**
 * Owner-only edit and delete for a post or job, in the card or detail where it is shown.
 * Deletion asks once inline; failures keep the item and say why.
 */
export function OwnerTools({
  noun,
  edit,
  remove,
}: {
  noun: "question" | "job";
  edit: string;
  remove: () => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  return (
    <>
      <Link className="tool" href={edit}>
        <Icon name="pencil" />
        Edit
      </Link>
      <button
        type="button"
        className="tool eb-danger"
        aria-expanded={confirming}
        onClick={() => {
          setConfirming(true);
          setMessage("");
        }}
      >
        <Icon name="trash-2" />
        Delete
      </button>
      {confirming && (
        <div
          className="stack snug eb-confirm"
          role="group"
          aria-label={`Confirm deleting this ${noun}`}
        >
          <p>
            {noun === "question"
              ? "Delete this post and its replies? This cannot be undone."
              : "Delete this job and its questions? This cannot be undone."}
          </p>
          <div className="actions">
            <button
              type="button"
              className="btn eb-danger"
              disabled={busy}
              aria-busy={busy || undefined}
              onClick={() => {
                setBusy(true);
                setMessage("");
                remove()
                  .catch(async (error: unknown) => {
                    const { describeFailure } =
                      await import("@/browser/failures");
                    setMessage(describeFailure(error));
                  })
                  .finally(() => {
                    setBusy(false);
                  });
              }}
            >
              Delete permanently
            </button>
            <button
              type="button"
              className="btn outline"
              onClick={() => {
                setConfirming(false);
              }}
            >
              {noun === "question" ? "Keep post" : "Keep job"}
            </button>
          </div>
        </div>
      )}
      {message && (
        <p role="alert" className="alert">
          {message}
        </p>
      )}
    </>
  );
}

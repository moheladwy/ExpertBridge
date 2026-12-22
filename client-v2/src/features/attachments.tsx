"use client";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Icon } from "@/design-system/identity";
import { mediaPolicy, uploadAccept, maxAttachments } from "@/contracts/media";
import type { Session } from "@/browser/session";
import type { Held } from "@/browser/drafts";
import {
  AttachmentBatch,
  blockedBy,
  type AttachmentRow,
  type AttachmentState,
  type KeptAttachment,
} from "./attachments-batch";

// Inlined at build time; release builds fail without them (next.config.ts).
const buildPolicy = () =>
  mediaPolicy({
    origin: process.env.NEXT_PUBLIC_MEDIA_ORIGIN,
    cacheControl: process.env.NEXT_PUBLIC_MEDIA_CACHE_CONTROL,
    maxSize: process.env.NEXT_PUBLIC_MEDIA_MAX_SIZE,
  });

const status: Record<AttachmentState, string> = {
  waiting: "Waiting…",
  preparing: "Preparing…",
  sending: "Uploading…",
  ready: "Ready",
  failed: "Upload failed",
};

function megabytes(size: number) {
  return (size / (1024 * 1024)).toFixed(size < 1024 * 1024 ? 2 : 1) + " MB";
}

/**
 * Shared media picker for posts, job postings and comments (presigned upload, then key + type).
 *
 * - `held`: the owner's in-memory slot for this composer. Rows survive a remount of the
 *   composer (a route retry): uploaded files keep their keys, unfinished ones return failed and
 *   retryable. They are never persisted and are dropped with the owner's memory.
 * - `frozen`: while the composer's submit is in flight, the files it is sending cannot be
 *   added, removed or retried.
 */
export function useAttachments(
  member: { session: Session; origin: string },
  {
    label = "Attach media",
    held = null,
    frozen = false,
  }: {
    label?: string;
    held?: Held<KeptAttachment[]> | null;
    frozen?: boolean;
  } = {},
) {
  const [view, setView] = useState<{
    batch: AttachmentBatch | null;
    rows: AttachmentRow[];
  }>({ batch: null, rows: [] });
  const [notice, setNotice] = useState("");
  const [policy] = useState(buildPolicy);
  const picker = useRef<HTMLInputElement>(null);
  const pickerId = useId();
  const { session, origin } = member;

  // One batch per signed-in owner: a new session aborts and forgets the previous owner's files.
  const batch = useMemo(() => {
    if (!policy.ok) return null;
    const target = { api: origin, ...policy.policy };
    const owned: AttachmentBatch = new AttachmentBatch(
      async (file, signal, phase) => {
        const { upload } = await import("@/browser/storage");
        return upload(session, target, file, signal, fetch, phase);
      },
      policy.policy.maxFileSize,
      (rows) => {
        setView({ batch: owned, rows });
      },
      (file) => URL.createObjectURL(file),
      (url) => {
        URL.revokeObjectURL(url);
      },
    );
    return owned;
  }, [session, origin, policy]);
  useEffect(() => {
    if (!batch) return;
    batch.open();
    batch.restore(held?.take() ?? []);
    return () => {
      // Kept for this owner only; a holder of an earlier owner or login writes nothing.
      held?.keep(batch.stash());
      batch.close();
    };
  }, [batch, held]);

  // Rows emitted by an earlier owner's batch are never shown or submitted.
  const rows = view.batch === batch ? view.rows : [];
  const settled = rows.filter((r) => r.state === "ready").length;
  const blocked = blockedBy(rows);
  const ui = !policy.ok ? (
    <p className="small muted" role="status">
      <Icon name="paperclip" /> Attachments are unavailable: media storage is
      not configured for this build.
    </p>
  ) : (
    <>
      <input
        ref={picker}
        id={pickerId}
        type="file"
        hidden
        multiple
        accept={uploadAccept}
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          if (frozen) return;
          setNotice(batch?.add(files) ?? "");
        }}
      />
      <button
        type="button"
        className="upload"
        disabled={!batch || frozen || rows.length >= maxAttachments}
        onClick={() => picker.current?.click()}
      >
        <Icon name="paperclip" />
        {label}
      </button>
      {notice && (
        <p className="small" role="alert">
          {notice}
        </p>
      )}
      {rows.length > 0 && (
        <>
          <p className="small" role="status" aria-live="polite">
            {settled} of {rows.length} attachments ready
            {blocked && settled < rows.length ? ` · ${blocked}` : ""}
          </p>
          <p className="small muted">
            Attachments are kept in this tab only until you send. Leaving or
            reloading the page drops them.
          </p>
          <progress
            value={settled}
            max={rows.length}
            aria-label="Attachments ready"
          />
          <ul className="stack snug eb-files" aria-label="Attachments">
            {rows.map((f) => (
              <li key={f.id} className="between">
                <span className="by">
                  {f.preview &&
                    (f.type.startsWith("video/") ? (
                      <video
                        src={f.preview}
                        muted
                        preload="metadata"
                        aria-hidden="true"
                        width={48}
                        height={48}
                      />
                    ) : (
                      // Local object-URL thumbnail; the file name link opens the full image.
                      <span
                        aria-hidden="true"
                        style={{
                          inlineSize: 48,
                          blockSize: 48,
                          flex: "none",
                          borderRadius: 8,
                          background: `center / cover no-repeat url("${f.preview}")`,
                        }}
                      />
                    ))}
                  <span>
                    {f.preview ? (
                      <a href={f.preview} target="_blank" rel="noopener">
                        <bdi>{f.name}</bdi>
                      </a>
                    ) : (
                      <bdi>{f.name}</bdi>
                    )}{" "}
                    <small>
                      {megabytes(f.size)} · {status[f.state]}
                    </small>
                  </span>
                </span>
                <span className="actions">
                  {f.state === "failed" && (
                    <button
                      type="button"
                      className="btn outline"
                      disabled={frozen}
                      onClick={() => {
                        if (!frozen) batch?.retry(f.id);
                      }}
                    >
                      Retry {f.name}
                    </button>
                  )}
                  <button
                    type="button"
                    className="ico"
                    aria-label={"Remove " + f.name}
                    disabled={frozen}
                    onClick={() => {
                      if (!frozen) batch?.remove(f.id);
                    }}
                  >
                    <Icon name="x" />
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );

  return {
    ui,
    /** Why the composer cannot submit yet (uploading or failed rows), or null. */
    blocked,
    uploading: blocked !== null,
    /** Rows (sent or not) that only this tab holds: leaving the page would drop them. */
    unsent: rows.length,
    /** Every attachment or an error; never a subset. */
    media: () => batch?.media() ?? [],
    reset: () => {
      batch?.clear();
      setNotice("");
    },
  };
}

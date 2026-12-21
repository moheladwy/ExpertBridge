"use client";
import { useEffect, useId, useRef, useState } from "react";
import { Icon } from "@/design-system/identity";
import { maxPostMedia, postMediaTypes } from "@/contracts/post";
import { trustedOrigin } from "@/contracts/origin";
import type { Session } from "@/browser/session";

type Attachment = {
  name: string;
  type: string;
  key?: string;
  state: "uploading" | "ready" | "failed";
};

/** Shared media picker for posts, job postings and comments (presigned upload, then key + type). */
export function useAttachments(
  member: { session: Session; origin: string },
  label = "Attach media",
) {
  const [files, setFiles] = useState<Attachment[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const uploads = useRef<AbortController | null>(null);
  const pickerId = useId();
  const mediaOrigin = process.env.NEXT_PUBLIC_MEDIA_ORIGIN;
  useEffect(() => {
    uploads.current = new AbortController();
    return () => uploads.current?.abort();
  }, []);

  async function attach(list: FileList | null) {
    if (!list || !mediaOrigin) return;
    const chosen = [...list].slice(0, maxPostMedia - files.length);
    for (const file of chosen) {
      const entry: Attachment = {
        name: file.name,
        type: file.type,
        state: "uploading",
      };
      setFiles((now) => [...now, entry]);
      try {
        if (!postMediaTypes.includes(file.type)) throw Error("type");
        const { upload } = await import("@/browser/storage");
        const k = await upload(
          member.session,
          {
            api: member.origin,
            storage: trustedOrigin(mediaOrigin),
            maxFileSize: 100 * 1024 * 1024,
          },
          file,
          uploads.current?.signal ?? new AbortController().signal,
        );
        setFiles((now) =>
          now.map((f) => (f === entry ? { ...f, key: k, state: "ready" } : f)),
        );
      } catch {
        setFiles((now) =>
          now.map((f) => (f === entry ? { ...f, state: "failed" } : f)),
        );
      }
    }
  }

  const ui = mediaOrigin ? (
    <>
      <input
        ref={picker}
        id={pickerId}
        type="file"
        hidden
        multiple
        accept={postMediaTypes.join(",")}
        onChange={(e) => {
          void attach(e.target.files);
          e.target.value = "";
        }}
      />
      <button
        type="button"
        className="upload"
        disabled={files.length >= maxPostMedia}
        onClick={() => picker.current?.click()}
      >
        <Icon name="paperclip" />
        {label}
      </button>
      {files.length > 0 && (
        <ul className="stack snug eb-files" aria-label="Attachments">
          {files.map((f, i) => (
            <li key={i} className="between">
              <span>
                <bdi>{f.name}</bdi>{" "}
                <small>
                  {f.state === "uploading"
                    ? "Uploading…"
                    : f.state === "failed"
                      ? "Upload failed"
                      : "Ready"}
                </small>
              </span>
              <button
                type="button"
                className="ico"
                aria-label={"Remove " + f.name}
                onClick={() => {
                  setFiles((now) => now.filter((x) => x !== f));
                }}
              >
                <Icon name="x" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  ) : null;

  return {
    ui,
    uploading: files.some((f) => f.state === "uploading"),
    media: () =>
      files.flatMap((f) =>
        f.state === "ready" && f.key ? [{ key: f.key, type: f.type }] : [],
      ),
    reset: () => {
      setFiles([]);
    },
  };
}

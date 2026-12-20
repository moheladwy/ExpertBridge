"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { Icon } from "@/design-system/identity";
import {
  maxPostMedia,
  postMediaTypes,
  validatePost,
  type PostErrors,
  type PostForm as Form,
} from "@/contracts/post";
import { trustedOrigin } from "@/contracts/origin";
import type { Member } from "../member-gate";
import { FormField } from "../account/field";

/** Drafts are scoped to the signed-in identity and the post, so accounts never see each other's text. */
export function draftKey(uid: string, postId?: string) {
  return postId
    ? `eb.draft.post-edit.${uid}.${postId}`
    : `eb.draft.post-new.${uid}`;
}
function readDraft(key: string): Form | null {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "null");
    return v && typeof v.title === "string" && typeof v.content === "string"
      ? { title: v.title, content: v.content }
      : null;
  } catch {
    return null;
  }
}
function writeDraft(key: string, form: Form | null) {
  try {
    if (form && (form.title.trim() || form.content.trim()))
      localStorage.setItem(key, JSON.stringify(form));
    else localStorage.removeItem(key);
  } catch {}
}

type Attachment = {
  name: string;
  type: string;
  key?: string;
  state: "uploading" | "ready" | "failed";
};

export function PostForm({
  member,
  postId,
  initial,
}: {
  member: Member;
  postId?: string;
  initial?: Form;
}) {
  const router = useRouter();
  const key = draftKey(member.session.uid, postId);
  const [form, setForm] = useState<Form>(
    () => initial ?? { title: "", content: "" },
  );
  const [restored, setRestored] = useState(false);
  const [errors, setErrors] = useState<PostErrors>({});
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [files, setFiles] = useState<Attachment[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const uploads = useRef(new AbortController());
  const pickerId = useId();
  const mediaOrigin = process.env.NEXT_PUBLIC_MEDIA_ORIGIN;
  const editing = Boolean(postId);

  useEffect(() => {
    const saved = readDraft(key);
    const base = initial ?? { title: "", content: "" };
    if (
      saved &&
      (saved.title !== base.title || saved.content !== base.content)
    ) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage is only readable after hydration
      setForm(saved);
      setRestored(true);
    }
  }, [key, initial]);
  useEffect(() => () => uploads.current.abort(), []);

  function update(next: Form) {
    setForm(next);
    writeDraft(key, next);
  }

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
          uploads.current.signal,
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

  async function submit() {
    const next = validatePost(form);
    setErrors(next);
    setMessage("");
    if (Object.keys(next).length) return;
    if (files.some((f) => f.state === "uploading")) {
      setMessage("Wait for attachments to finish uploading.");
      return;
    }
    setBusy(true);
    try {
      const posts = await import("@/browser/posts");
      const media = files.flatMap((f) =>
        f.state === "ready" && f.key ? [{ key: f.key, type: f.type }] : [],
      );
      const saved = postId
        ? await posts.editPost(member.session, member.origin, postId, form)
        : await posts.createPost(member.session, member.origin, form, media);
      writeDraft(key, null);
      const { forgetFeeds } = await import("./feed");
      forgetFeeds();
      router.push("/posts/" + saved.id);
    } catch (error) {
      const { failureCopy, ApiFailure } = await import("@/browser/api");
      // The draft stays in this browser, so nothing typed is lost on failure.
      setMessage(
        (error instanceof ApiFailure
          ? failureCopy[error.kind]
          : failureCopy.unavailable) + " Your draft is saved on this device.",
      );
      setBusy(false);
    }
  }

  return (
    <section className="stack card">
      {restored && (
        <p className="note" role="status">
          We restored your unsaved draft.{" "}
          <button
            type="button"
            className="action"
            onClick={() => {
              writeDraft(key, null);
              setForm(initial ?? { title: "", content: "" });
              setRestored(false);
            }}
          >
            Discard draft
          </button>
        </p>
      )}
      <form
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <FormField
          label="Question title"
          name="title"
          maxLength={256}
          hint="At least 3 words."
          value={form.title}
          error={errors.title}
          dir="auto"
          onChange={(e) => update({ ...form, title: e.target.value })}
        />
        <div className="field">
          <label htmlFor={pickerId + "-body"}>Details</label>
          <textarea
            id={pickerId + "-body"}
            name="body"
            maxLength={5000}
            dir="auto"
            value={form.content}
            aria-invalid={errors.content ? true : undefined}
            aria-describedby={
              pickerId +
              "-hint" +
              (errors.content ? " " + pickerId + "-err" : "")
            }
            onChange={(e) => update({ ...form, content: e.target.value })}
          />
          <small id={pickerId + "-hint"}>
            At least 10 words. Up to 5,000 characters.
          </small>
          {errors.content && (
            <span className="field-error" id={pickerId + "-err"}>
              {errors.content}
            </span>
          )}
        </div>
        {!editing && mediaOrigin && (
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
              Attach media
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
                      onClick={() =>
                        setFiles((now) => now.filter((x) => x !== f))
                      }
                    >
                      <Icon name="x" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        <div className="between divide">
          <Link className="tool" href={postId ? "/posts/" + postId : "/home"}>
            Cancel
          </Link>
          <button
            className="btn"
            type="submit"
            disabled={busy}
            aria-busy={busy || undefined}
          >
            {busy ? "Saving…" : editing ? "Save changes" : "Publish question"}
          </button>
        </div>
        <p role="alert" className={message ? "alert" : undefined}>
          {message}
        </p>
      </form>
    </section>
  );
}

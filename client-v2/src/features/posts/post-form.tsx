"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import {
  validatePost,
  validatePostEdit,
  type PostErrors,
  type PostForm as Form,
} from "@/contracts/post";
import { useAttachments } from "../attachments";
import type { Member } from "../member-gate";
import { FormField } from "../account/field";
import { useEntityStore } from "../entities";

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
  const store = useEntityStore();
  const key = draftKey(member.session.uid, postId);
  const [form, setForm] = useState<Form>(
    () => initial ?? { title: "", content: "" },
  );
  const [restored, setRestored] = useState(false);
  const [errors, setErrors] = useState<PostErrors>({});
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const pickerId = useId();
  const files = useAttachments(member);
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

  function update(next: Form) {
    setForm(next);
    writeDraft(key, next);
  }

  async function submit() {
    // Publishing asks for a full question; an edit only needs the API's bounded, nonempty text.
    const next = editing ? validatePostEdit(form) : validatePost(form);
    setErrors(next);
    setMessage("");
    if (Object.keys(next).length) return;
    if (!editing && files.blocked) {
      setMessage(files.blocked);
      return;
    }
    setBusy(true);
    try {
      const posts = await import("@/browser/posts");
      const media = files.media();
      const saved = postId
        ? await posts.editPost(member.session, member.origin, postId, form)
        : await posts.createPost(member.session, member.origin, form, media);
      writeDraft(key, null);
      // An edit updates the retained lists in place; a new question restarts the feed. The
      // store is this form's own: a store of an ended session ignores the write.
      if (postId) store?.put("post", saved);
      else store?.reset("post");
      router.push("/posts/" + saved.id);
    } catch (error) {
      const { describeFailure, FieldFailure } =
        await import("@/browser/failures");
      // The API's field errors land on the matching inputs.
      if (error instanceof FieldFailure)
        setErrors({ title: error.fields.title, content: error.fields.content });
      // The draft stays in this browser, so nothing typed is lost on failure.
      setMessage(
        describeFailure(error) + " Your draft is saved on this device.",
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
          hint={editing ? "At least 3 characters." : "At least 3 words."}
          value={form.title}
          error={errors.title}
          dir="auto"
          onChange={(e) => {
            update({ ...form, title: e.target.value });
          }}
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
            onChange={(e) => {
              update({ ...form, content: e.target.value });
            }}
          />
          <small id={pickerId + "-hint"}>
            {editing ? "At least 3 characters." : "At least 10 words."} Up to
            5,000 characters.
          </small>
          {errors.content && (
            <span className="field-error" id={pickerId + "-err"}>
              {errors.content}
            </span>
          )}
        </div>
        {!editing && files.ui}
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

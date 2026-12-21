"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import {
  validatePost,
  validatePostEdit,
  type PostErrors,
  type PostForm as Form,
} from "@/contracts/post";
import { editDraftOf, rebase, type EditDraft } from "@/browser/drafts";
import { isCurrent, owned } from "@/browser/session";
import { useAttachments } from "../attachments";
import type { KeptAttachment } from "../attachments-batch";
import { useEntityStore } from "../entities";
import type { Member } from "../member-gate";
import { FormField } from "../account/field";
import {
  ConfirmDiscard,
  draftNote,
  hasAttachments,
  useDraft,
  useHeld,
  useLeaveWarning,
} from "../use-draft";

const blank: Form = { title: "", content: "" };
const fields = ["title", "content"] as const;
const isForm = (value: unknown): value is Form =>
  Boolean(value) &&
  typeof value === "object" &&
  fields.every(
    (field) => typeof (value as Record<string, unknown>)[field] === "string",
  );
const isEdit = editDraftOf<Form>(fields);
const same = (a: Form, b: Form) =>
  fields.every((field) => a[field] === b[field]);

/** The draft name; the owner (Firebase UID) is part of every key, so accounts never share text. */
export function draftName(postId?: string) {
  return postId ? "post-edit:" + postId : "post-new";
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
  const editing = Boolean(postId);
  const base = initial ?? blank;
  // Questions are public once published and the legacy client kept them for 24 hours on
  // this device, so they persist; edits remember the saved values they started from.
  const draft = useDraft<Form | EditDraft<Form>>({
    name: draftName(postId),
    validate: editing ? isEdit : isForm,
    persist: true,
  });
  const [start] = useState(() => {
    const saved = draft.restored;
    if (!saved) return { form: base, note: "" };
    if (!("base" in saved))
      return same(saved, base)
        ? { form: base, note: "" }
        : { form: saved, note: "We restored your unsaved draft." };
    const { form, changed, conflicts } = rebase(saved, base);
    if (!changed) return { form: base, note: "" };
    return {
      form,
      note: conflicts.length
        ? `We restored your unsaved draft. The saved ${conflicts.join(" and ")} changed since; check before saving.`
        : "We restored your unsaved draft.",
    };
  });
  const [form, setForm] = useState<Form>(start.form);
  const [restored, setRestored] = useState(start.note);
  const [errors, setErrors] = useState<PostErrors>({});
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  // While a save is in flight the fields, files, cancel and discard are frozen: what is on
  // screen is exactly what is being sent, so its success can never clear newer work (L5).
  const sending = useRef(false);
  const [confirm, setConfirm] = useState<"cancel" | "discard" | null>(null);
  const pickerId = useId();
  const files = useAttachments(member, {
    held: useHeld<KeptAttachment[]>(draftName(postId) + ":media"),
    frozen: busy,
  });
  // The cache of the viewer who opened this editor, never whoever is current later.
  const store = useEntityStore();
  const attached = !editing && hasAttachments(files);
  const dirty = !same(form, base) || attached;
  const cancelHref = postId ? "/posts/" + postId : "/home";
  useLeaveWarning(dirty, draft.status, !editing && files.unsent > 0);

  function update(next: Form) {
    if (sending.current) return;
    setForm(next);
    if (same(next, base)) draft.discard();
    else draft.save(editing ? { base, form: next } : next);
  }
  function discard() {
    if (sending.current) return;
    draft.discard();
    files.reset();
    setForm(base);
    setRestored("");
    setConfirm(null);
  }

  async function submit() {
    if (sending.current) return;
    // Publishing asks for a full question; an edit only needs the API's bounded, nonempty text.
    const next = editing ? validatePostEdit(form) : validatePost(form);
    setErrors(next);
    setMessage("");
    if (Object.keys(next).length) return;
    if (!editing && files.blocked) {
      setMessage(files.blocked);
      return;
    }
    const session = member.session;
    sending.current = true;
    setBusy(true);
    try {
      // Every step settles only for the session that started it: a late import or body
      // after logout, another account or a fresh login touches no cache, draft or route.
      const posts = await owned(session, import("@/browser/posts"));
      const media = files.media();
      const saved = await owned(
        session,
        postId
          ? posts.editPost(session, member.origin, postId, form)
          : posts.createPost(session, member.origin, form, media),
      );
      draft.discard();
      // Sent with the question: nothing is held for the next composer.
      files.reset();
      // An edit updates the retained lists in place; a new question restarts the feed.
      if (postId) store?.put("post", saved);
      else store?.reset("post");
      router.push("/posts/" + saved.id);
    } catch (error) {
      if (!isCurrent(session)) return;
      const failures = await import("@/browser/failures").catch(() => null);
      if (!isCurrent(session)) return;
      // The API's field errors land on the matching inputs.
      if (failures && error instanceof failures.FieldFailure)
        setErrors({ title: error.fields.title, content: error.fields.content });
      const why = failures
        ? failures.describeFailure(error)
        : "We could not reach ExpertBridge. Try again.";
      setMessage([why, draftNote(draft.status, true)].join(" ").trim());
      sending.current = false;
      setBusy(false);
    }
  }

  const note = draftNote(draft.status, true);
  return (
    <section className="stack card">
      {restored && (
        <p className="note" role="status">
          {restored}{" "}
          <button
            type="button"
            className="action"
            disabled={busy}
            onClick={() => {
              setConfirm("discard");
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
          readOnly={busy}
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
            readOnly={busy}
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
        {confirm ? (
          <ConfirmDiscard
            busy={busy}
            onKeep={() => {
              setConfirm(null);
            }}
            onDiscard={() => {
              if (sending.current) return;
              const leaving = confirm === "cancel";
              discard();
              if (leaving) router.push(cancelHref);
            }}
          />
        ) : (
          <div className="between divide">
            {dirty || busy ? (
              <button
                type="button"
                className="tool"
                disabled={busy}
                onClick={() => {
                  setConfirm("cancel");
                }}
              >
                Cancel
              </button>
            ) : (
              <Link className="tool" href={cancelHref}>
                Cancel
              </Link>
            )}
            <button
              className="btn"
              type="submit"
              disabled={busy}
              aria-busy={busy || undefined}
            >
              {busy ? "Saving…" : editing ? "Save changes" : "Publish question"}
            </button>
          </div>
        )}
        {note && draft.status !== "saved" && !message && (
          <p
            className={draft.status === "failed" ? "alert" : "small muted"}
            role="status"
          >
            {note}
          </p>
        )}
        <p role="alert" className={message ? "alert" : undefined}>
          {message}
        </p>
      </form>
    </section>
  );
}

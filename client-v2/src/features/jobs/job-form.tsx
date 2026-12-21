"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AREA_MAX,
  validateJob,
  type JobErrors,
  type JobForm as Form,
  type JobPosting,
} from "@/contracts/job";
import { amountHint, moneyBounds } from "@/contracts/money";
import { editDraftOf, rebase, type EditDraft } from "@/browser/drafts";
import { isCurrent, owned, type Session } from "@/browser/session";
import { MemberGate, type Member } from "../member-gate";
import { useEntityStore } from "../entities";
import { FormField } from "../account/field";
import { useAttachments } from "../attachments";
import type { KeptAttachment } from "../attachments-batch";
import {
  ConfirmDiscard,
  draftNote,
  hasAttachments,
  useDraft,
  useHeld,
  useLeaveWarning,
} from "../use-draft";

const empty: Form = { title: "", budget: "", area: "", content: "" };
const fields = ["title", "budget", "area", "content"] as const;
const isForm = (value: unknown): value is Form =>
  Boolean(value) &&
  typeof value === "object" &&
  fields.every(
    (field) => typeof (value as Record<string, unknown>)[field] === "string",
  );
const isEdit = editDraftOf<Form>(fields);
const same = (a: Form, b: Form) =>
  fields.every((field) => a[field] === b[field]);
/**
 * Versioned draft names (see `@/browser/drafts`). Unversioned `eb.draft.job-*` values from
 * earlier previews are never read: one could hold a location shortened to 120 characters and
 * silently overwrite the saved one on an unrelated edit.
 */
export function draftName(id?: string) {
  return id ? "job-edit:" + id : "job-new";
}
const fieldNames: Record<keyof Form, string> = {
  title: "title",
  budget: "budget",
  area: "location",
  content: "description",
};

function Editor({
  member,
  id,
  initial,
}: {
  member: Member;
  id?: string;
  initial?: Form;
}) {
  const router = useRouter();
  const base = initial ?? empty;
  // Job text is published to everyone and the legacy client kept it for 24 hours on this
  // device, so it persists; an edit draft remembers the saved values it started from and
  // only the fields the owner changed are restored.
  const draft = useDraft<Form | EditDraft<Form>>({
    name: draftName(id),
    validate: id ? isEdit : isForm,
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
        ? `We restored your unsaved draft. The saved ${conflicts.map((f) => fieldNames[f]).join(" and ")} changed since; check before saving.`
        : "We restored your unsaved draft.",
    };
  });
  const [form, setForm] = useState<Form>(start.form);
  const [restored, setRestored] = useState(start.note);
  const [errors, setErrors] = useState<JobErrors>({});
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  // While a save or delete is in flight the fields, files, cancel, discard and the other
  // action are frozen: its outcome can never clear or overwrite newer work (L5).
  const sending = useRef(false);
  const [confirming, setConfirming] = useState(false);
  const [confirm, setConfirm] = useState<"cancel" | "discard" | null>(null);
  const bodyId = useId();
  const files = useAttachments(member, {
    held: useHeld<KeptAttachment[]>(draftName(id) + ":media"),
    frozen: busy,
  });
  // The cache of the viewer who opened this editor, never whoever is current later.
  const store = useEntityStore();
  const dirty = !same(form, base) || (!id && hasAttachments(files));
  const cancelHref = id ? "/job/" + id : "/jobs";
  useLeaveWarning(dirty, draft.status, !id && files.unsent > 0);
  const update = (next: Form) => {
    if (sending.current) return;
    setForm(next);
    if (same(next, base)) draft.discard();
    else draft.save(id ? { base, form: next } : next);
  };
  function discard() {
    if (sending.current) return;
    draft.discard();
    files.reset();
    setForm(base);
    setRestored("");
    setConfirm(null);
  }
  /** Start one save or delete; false when another is already in flight. */
  function begin() {
    if (sending.current) return false;
    sending.current = true;
    setBusy(true);
    return true;
  }
  async function fail(session: Session, error: unknown) {
    if (!isCurrent(session)) return;
    const failures = await import("@/browser/failures").catch(() => null);
    if (!isCurrent(session)) return;
    const why = failures
      ? failures.describeFailure(error)
      : "We could not reach ExpertBridge. Try again.";
    setMessage([why, draftNote(draft.status, true)].join(" ").trim());
    sending.current = false;
    setBusy(false);
  }
  async function save() {
    if (sending.current) return;
    const next = validateJob(form);
    setErrors(next);
    setMessage("");
    if (Object.keys(next).length) return;
    if (!id && files.blocked) {
      setMessage(files.blocked);
      return;
    }
    const session = member.session;
    if (!begin()) return;
    try {
      // Every step settles only for the session that started it: a late import or
      // body after logout, another account or a fresh login changes nothing here.
      const jobs = await owned(session, import("@/browser/jobs"));
      const saved = await owned(
        session,
        id
          ? jobs.editJob(session, member.origin, id, base, form)
          : jobs.createJob(session, member.origin, form, files.media()),
      );
      draft.discard();
      // Sent with the job: nothing is held for the next composer.
      files.reset();
      // The warm job list starts over after a create or an edit.
      store?.reset("job");
      // Nothing changed: no PATCH was sent, so return to the unchanged job.
      router.push("/job/" + (saved?.id ?? id));
    } catch (error) {
      await fail(session, error);
    }
  }
  async function remove(jobId: string) {
    const session = member.session;
    if (!begin()) return;
    try {
      const jobs = await owned(session, import("@/browser/jobs"));
      await owned(session, jobs.deleteJob(session, member.origin, jobId));
      draft.discard();
      store?.remove("job", jobId);
      router.push("/jobs");
    } catch (error) {
      await fail(session, error);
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
          save().catch(reportError);
        }}
      >
        <FormField
          label="Job title"
          name="title"
          maxLength={256}
          hint="At least 3 words."
          dir="auto"
          value={form.title}
          error={errors.title}
          readOnly={busy}
          onChange={(e) => {
            update({ ...form, title: e.target.value });
          }}
        />
        <div className="split">
          <FormField
            label="Budget (USD)"
            name="budget"
            inputMode="decimal"
            hint={amountHint(form.budget, moneyBounds.budget, "Budget")}
            value={form.budget}
            error={errors.budget}
            readOnly={busy}
            onChange={(e) => {
              update({ ...form, budget: e.target.value });
            }}
          />
          <FormField
            label="Location"
            name="area"
            maxLength={AREA_MAX}
            hint="Leave blank for remote work."
            dir="auto"
            value={form.area}
            error={errors.area}
            readOnly={busy}
            onChange={(e) => {
              update({ ...form, area: e.target.value });
            }}
          />
        </div>
        <div className="field">
          <label htmlFor={bodyId}>Project description</label>
          <textarea
            id={bodyId}
            maxLength={5000}
            dir="auto"
            readOnly={busy}
            value={form.content}
            aria-invalid={errors.content ? true : undefined}
            aria-describedby={
              bodyId + "-hint" + (errors.content ? " " + bodyId + "-err" : "")
            }
            onChange={(e) => {
              update({ ...form, content: e.target.value });
            }}
          />
          <small id={bodyId + "-hint"}>
            At least 10 words. Up to 5,000 characters.
          </small>
          {errors.content && (
            <span className="field-error" id={bodyId + "-err"}>
              {errors.content}
            </span>
          )}
        </div>
        {!id && files.ui}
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
              {busy ? "Saving…" : id ? "Save changes" : "Publish job"}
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
      {id && (
        <div className="stack divide">
          {!confirming ? (
            <button
              type="button"
              className="btn outline eb-danger"
              disabled={busy}
              onClick={() => {
                setConfirming(true);
              }}
            >
              Delete job
            </button>
          ) : (
            <div className="stack" role="group" aria-label="Confirm delete">
              <p>
                Delete this job? Applicants will no longer see it. This cannot
                be undone.
              </p>
              <div className="actions">
                <button
                  type="button"
                  className="btn eb-danger"
                  disabled={busy}
                  onClick={() => {
                    remove(id).catch(reportError);
                  }}
                >
                  Delete permanently
                </button>
                <button
                  type="button"
                  className="btn outline"
                  disabled={busy}
                  onClick={() => {
                    setConfirming(false);
                  }}
                >
                  Keep job
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function EditLoader({ member, id }: { member: Member; id: string }) {
  const [state, set] = useState<
    | { kind: "loading" }
    | { kind: "ok"; job: JobPosting }
    | { kind: "denied" | "missing" | "error" }
  >({
    kind: "loading",
  });
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let live = true;
    import("@/browser/jobs")
      .then(({ readJob }) => readJob(member.session, member.origin, id))
      .then((job) => {
        if (live) {
          set(
            job.author.profileId === member.profileId
              ? { kind: "ok", job }
              : { kind: "denied" },
          );
        }
      })
      .catch(async (error) => {
        const { ApiFailure } = await import("@/browser/api");
        if (!live) return;
        const k = error instanceof ApiFailure ? error.kind : "unavailable";
        set({
          kind:
            k === "missing" ? "missing" : k === "denied" ? "denied" : "error",
        });
      });
    return () => {
      live = false;
    };
  }, [member, id, attempt]);
  const initial = useMemo(
    () =>
      state.kind === "ok"
        ? {
            title: state.job.title,
            budget: String(state.job.budget),
            // The exact stored value, never the shortened display summary.
            area: state.job.areaValue,
            content: state.job.content,
          }
        : undefined,
    [state],
  );
  if (state.kind === "loading") return <p role="status">Loading your job…</p>;
  if (state.kind === "ok")
    return <Editor member={member} id={id} initial={initial} />;
  const copy = {
    denied: "You can only edit jobs you posted.",
    missing: "This job no longer exists.",
    error: "We could not load this job.",
  }[state.kind];
  return (
    <section className="stack card">
      <p role="alert" className="alert">
        {copy}
      </p>
      <div className="actions">
        {state.kind === "error" && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              retry((n) => n + 1);
            }}
          >
            Try again
          </button>
        )}
        <Link
          className="btn outline"
          href={state.kind === "missing" ? "/jobs" : "/job/" + id}
        >
          {state.kind === "missing" ? "Browse jobs" : "View job"}
        </Link>
      </div>
    </section>
  );
}

export function CreateJob() {
  return (
    <MemberGate title="Post a job">
      {(member) => (
        <div className="stack airy">
          <div className="headingline">
            <h1>Post a job</h1>
          </div>
          <Editor member={member} />
        </div>
      )}
    </MemberGate>
  );
}
export function EditJob({ id }: { id: string }) {
  return (
    <MemberGate title="Edit job">
      {(member) => (
        <div className="stack airy">
          <div className="headingline">
            <h1>Edit job</h1>
          </div>
          <EditLoader member={member} id={id} />
        </div>
      )}
    </MemberGate>
  );
}

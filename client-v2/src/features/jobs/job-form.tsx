"use client";
import { asyncEvent } from "@/features/async-event";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useState } from "react";
import {
  AREA_MAX,
  validateJob,
  type JobErrors,
  type JobForm as Form,
  type JobPosting,
} from "@/contracts/job";
import { amountHint, moneyBounds } from "@/contracts/money";
import { MemberGate, type Member } from "../member-gate";
import { FormField } from "../account/field";
import { forgetJobs } from "./jobs-feed";
import { useEntityStore } from "../entities";
import { useAttachments } from "../attachments";

const empty: Form = { title: "", budget: "", area: "", content: "" };
function draftKey(uid: string, id?: string) {
  return id ? `eb.draft.job-edit.${uid}.${id}` : `eb.draft.job-new.${uid}`;
}
function readDraft(key: string): Form | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    if (!value || typeof value !== "object") return null;
    const { title, budget, area, content } = value as Record<string, unknown>;
    return typeof title === "string" &&
      typeof budget === "string" &&
      typeof area === "string" &&
      typeof content === "string"
      ? { title, budget, area, content }
      : null;
  } catch {
    return null;
  }
}
function writeDraft(key: string, f: Form | null) {
  try {
    if (f && Object.values(f).some((x) => x.trim()))
      localStorage.setItem(key, JSON.stringify(f));
    else localStorage.removeItem(key);
  } catch {}
}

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
  const store = useEntityStore();
  const key = draftKey(member.session.uid, id);
  const [form, setForm] = useState<Form>(initial ?? empty);
  const [restored, setRestored] = useState(false);
  const [errors, setErrors] = useState<JobErrors>({});
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const bodyId = useId();
  const files = useAttachments(member);
  useEffect(() => {
    const saved = readDraft(key);
    const base = initial ?? empty;
    if (saved && JSON.stringify(saved) !== JSON.stringify(base)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage is only readable after hydration
      setForm(saved);
      setRestored(true);
    }
  }, [key, initial]);
  const update = (next: Form) => {
    setForm(next);
    writeDraft(key, next);
  };
  async function fail(error: unknown) {
    const { failureCopy, ApiFailure } = await import("@/browser/api");
    setMessage(
      (error instanceof ApiFailure
        ? failureCopy[error.kind]
        : failureCopy.unavailable) + " Your draft is saved on this device.",
    );
    setBusy(false);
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
              setForm(initial ?? empty);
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
        onSubmit={asyncEvent(async (e) => {
          e.preventDefault();
          const next = validateJob(form);
          setErrors(next);
          setMessage("");
          if (Object.keys(next).length) return;
          if (!id && files.blocked) {
            setMessage(files.blocked);
            return;
          }
          setBusy(true);
          try {
            const jobs = await import("@/browser/jobs");
            const saved = id
              ? await jobs.editJob(
                  member.session,
                  member.origin,
                  id,
                  initial ?? empty,
                  form,
                )
              : await jobs.createJob(
                  member.session,
                  member.origin,
                  form,
                  files.media(),
                );
            writeDraft(key, null);
            forgetJobs(store);
            // Nothing changed: no PATCH was sent, so return to the unchanged job.
            router.push("/job/" + (saved?.id ?? id));
          } catch (error) {
            await fail(error);
          }
        })}
      >
        <FormField
          label="Job title"
          name="title"
          maxLength={256}
          hint="At least 3 words."
          dir="auto"
          value={form.title}
          error={errors.title}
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
        <div className="between divide">
          <Link className="tool" href={id ? "/job/" + id : "/jobs"}>
            Cancel
          </Link>
          <button
            className="btn"
            type="submit"
            disabled={busy}
            aria-busy={busy || undefined}
          >
            {busy ? "Saving…" : id ? "Save changes" : "Publish job"}
          </button>
        </div>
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
                  onClick={asyncEvent(async () => {
                    setBusy(true);
                    try {
                      const jobs = await import("@/browser/jobs");
                      await jobs.deleteJob(member.session, member.origin, id);
                      writeDraft(key, null);
                      forgetJobs(store, id);
                      router.push("/jobs");
                    } catch (error) {
                      await fail(error);
                    }
                  })}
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

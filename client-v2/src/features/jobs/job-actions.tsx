"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { Icon } from "@/design-system/identity";
import { validateApply, type JobPosting } from "@/contracts/job";
import { applyVote } from "@/contracts/post";
import { withReturn } from "@/contracts/return-to";
import { useAccess } from "../access";
import { FormField } from "../account/field";

/** Viewer-specific layer: owner tools, application state and the apply form exist only in the browser. */
export function JobActions({ id, self }: { id: string; self: string }) {
  const access = useAccess();
  const member = access.kind === "ready" ? access : null;
  const [job, setJob] = useState<JobPosting | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ offeredCost: "", coverLetter: "" });
  const [errors, setErrors] = useState<ReturnType<typeof validateApply>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const coverId = useId();
  useEffect(() => {
    if (!member) return;
    let live = true;
    import("@/browser/jobs")
      .then(({ readJob }) => readJob(member.session, member.origin, id))
      .then((j) => live && setJob(j))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [member, id]);

  if (access.kind === "checking") return null;
  if (!member)
    return (
      <div className="actions">
        <Link className="btn" href={withReturn("/login", self)}>
          Sign in to apply
        </Link>
      </div>
    );
  if (failed)
    return (
      <p className="muted">
        Your application status is unavailable. Reload to try again.
      </p>
    );
  if (!job)
    return (
      <p role="status" className="muted">
        Checking your access…
      </p>
    );
  if (job.author.profileId === member.profileId)
    return (
      <div className="actions">
        <Link className="btn" href={`/job/${id}/applications`}>
          <Icon name="users" />
          View applicants
        </Link>
        <Link className="btn outline" href={`/job-postings/${id}/edit`}>
          <Icon name="pencil" />
          Edit job
        </Link>
      </div>
    );
  if (job.applied)
    return (
      <p className="note" role="status">
        <Icon name="check" /> You applied for this job. The hirer will contact
        you with an offer.
      </p>
    );
  if (!open)
    return (
      <div className="actions">
        <button type="button" className="btn" onClick={() => setOpen(true)}>
          Apply for this job
        </button>
      </div>
    );
  return (
    <form
      className="stack"
      noValidate
      aria-label="Apply for this job"
      onSubmit={async (e) => {
        e.preventDefault();
        const next = validateApply(form);
        setErrors(next);
        if (Object.keys(next).length) return;
        setBusy(true);
        setMessage("");
        try {
          const jobs = await import("@/browser/jobs");
          await jobs.apply(member.session, member.origin, id, form);
          setJob({ ...job, applied: true });
        } catch (error) {
          const { failureCopy, ApiFailure } = await import("@/browser/api");
          setMessage(
            error instanceof ApiFailure
              ? failureCopy[error.kind]
              : failureCopy.unavailable,
          );
        } finally {
          setBusy(false);
        }
      }}
    >
      <FormField
        label="Your price (USD)"
        name="offeredCost"
        inputMode="decimal"
        value={form.offeredCost}
        error={errors.offeredCost}
        onChange={(e) => setForm({ ...form, offeredCost: e.target.value })}
      />
      <div className="field">
        <label htmlFor={coverId}>Message to the hirer (optional)</label>
        <textarea
          id={coverId}
          maxLength={1000}
          dir="auto"
          value={form.coverLetter}
          aria-invalid={errors.coverLetter ? true : undefined}
          onChange={(e) => setForm({ ...form, coverLetter: e.target.value })}
        />
        {errors.coverLetter && (
          <span className="field-error">{errors.coverLetter}</span>
        )}
      </div>
      <div className="between divide">
        <button type="button" className="tool" onClick={() => setOpen(false)}>
          Cancel
        </button>
        <button
          type="submit"
          className="btn"
          disabled={busy}
          aria-busy={busy || undefined}
        >
          {busy ? "Sending…" : "Send application"}
        </button>
      </div>
      <p role="alert" className={message ? "alert" : undefined}>
        {message}
      </p>
    </form>
  );
}

export function QuestionForm({ id, self }: { id: string; self: string }) {
  const access = useAccess();
  const router = useRouter();
  const field = useId();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  if (access.kind !== "ready")
    return access.kind === "checking" ? null : (
      <p>
        <Link
          className="action"
          href={withReturn("/login", self + "#questions")}
        >
          Sign in to ask a question
        </Link>
      </p>
    );
  return (
    <form
      className="stack"
      noValidate
      onSubmit={async (e) => {
        e.preventDefault();
        const content = text.trim();
        if (!content) return setMessage("Write a comment first.");
        if (content.length > 5000)
          return setMessage("Use 5,000 characters or fewer.");
        setBusy(true);
        setMessage("");
        try {
          const { apiRequest, json } = await import("@/browser/api");
          await json(
            await apiRequest(
              access.session,
              access.origin,
              "POST",
              "/api/comments",
              { body: { jobPostingId: id, content } },
            ),
          );
          setText("");
          router.refresh();
        } catch (error) {
          const { failureCopy, ApiFailure } = await import("@/browser/api");
          setMessage(
            error instanceof ApiFailure
              ? failureCopy[error.kind]
              : failureCopy.unavailable,
          );
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="field">
        <label htmlFor={field}>Add a comment</label>
        <textarea
          id={field}
          maxLength={5000}
          dir="auto"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </div>
      <button
        className="btn"
        type="submit"
        disabled={busy}
        aria-busy={busy || undefined}
      >
        {busy ? "Sending…" : "Send comment"}
      </button>
      <p role="alert" className={message ? "alert" : undefined}>
        {message}
      </p>
    </form>
  );
}
/** Job posting votes: public net count for guests, personal vote for members. */
export function JobVotes({
  id,
  votes,
  self,
}: {
  id: string;
  votes: number;
  self: string;
}) {
  const access = useAccess();
  const member = access.kind === "ready" ? access : null;
  const [job, setJob] = useState<JobPosting | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!member) return;
    let live = true;
    import("@/browser/jobs")
      .then(({ readJob }) => readJob(member.session, member.origin, id))
      .then((j) => live && setJob(j))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [member, id]);
  const net = job ? job.upvotes - job.downvotes : votes;
  async function vote(direction: "up" | "down") {
    if (!member || !job || busy) return;
    setBusy(true);
    setNotice("");
    const before = job;
    setJob(applyVote(job, direction));
    try {
      const { voteJob } = await import("@/browser/jobs");
      setJob(await voteJob(member.session, member.origin, id, direction));
    } catch (error) {
      setJob(before);
      const { failureCopy, ApiFailure } = await import("@/browser/api");
      setNotice(
        error instanceof ApiFailure
          ? failureCopy[error.kind]
          : failureCopy.unavailable,
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="posttool divide">
        {member && job ? (
          <>
            <button
              type="button"
              className={job.vote === "up" ? "tool on" : "tool"}
              aria-pressed={job.vote === "up"}
              aria-label={`Upvote job, ${net} net votes`}
              disabled={busy}
              onClick={() => void vote("up")}
            >
              <Icon name="arrow-up" />
              {net}
            </button>
            <button
              type="button"
              className={job.vote === "down" ? "ico on" : "ico"}
              aria-pressed={job.vote === "down"}
              aria-label="Downvote job"
              title="Downvote"
              disabled={busy}
              onClick={() => void vote("down")}
            >
              <Icon name="arrow-down" />
            </button>
          </>
        ) : access.kind === "checking" || member ? (
          <span className="tool">
            <Icon name="arrow-up" />
            {net} net votes
          </span>
        ) : (
          <Link
            className="tool"
            href={withReturn("/login", self)}
            aria-label={`Sign in to vote, ${net} net votes`}
          >
            <Icon name="arrow-up" />
            {net} net votes
          </Link>
        )}
      </div>
      <p role="alert" className={notice ? "alert" : undefined}>
        {notice}
      </p>
    </>
  );
}

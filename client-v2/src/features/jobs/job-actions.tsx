"use client";
import { asyncEvent } from "@/features/async-event";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Icon } from "@/design-system/identity";
import { validateApply, type JobPosting } from "@/contracts/job";
import { amountHint, moneyBounds, readMoney } from "@/contracts/money";
import { withReturn } from "@/contracts/return-to";
import type { EntityStore } from "@/browser/entity-store";
import { useAccess } from "../access";
import { FormField } from "../account/field";
import { CommentForm, questionCopy } from "../comments";
import type { Member } from "../member-gate";
import { MediaGallery } from "../posts/post-card";
import { useEntity, useViewer } from "../entities";
import { OwnerTools } from "../posts/owner-tools";
import { removeJobPosting, voteJobPosting } from "../posts/mutations";

/** Viewer-specific layer: owner tools, application state and the apply form exist only in the browser. */
export function JobActions({ id, self }: { id: string; self: string }) {
  const access = useAccess();
  const member = access.kind === "ready" ? access : null;
  // The same viewer snapshot JobVotes uses: one read per job, retryable, cleared on success.
  const { store, value: job, snapshot, retry } = useEntity("job", id);
  if (access.kind === "checking") return null;
  if (!member)
    return (
      <div className="actions">
        <Link className="btn" href={withReturn("/login", self)}>
          Sign in to apply
        </Link>
      </div>
    );
  // A failed read is always retryable, even while a copy this viewer loaded earlier is shown.
  const retrying = snapshot.status === "failed" && (
    <div className="stack snug">
      <p role="status" className="muted">
        {job
          ? "Your application status could not be refreshed. Showing what you loaded earlier."
          : "Your application status is unavailable."}
      </p>
      <button type="button" className="btn outline" onClick={retry}>
        Try again
      </button>
    </div>
  );
  if (!job)
    return (
      retrying || (
        <p role="status" className="muted">
          Checking your access…
        </p>
      )
    );
  return (
    <>
      {retrying}
      <ApplyPanel id={id} job={job} member={member} store={store} />
    </>
  );
}

function ApplyPanel({
  id,
  job,
  member,
  store,
}: {
  id: string;
  job: JobPosting;
  member: Member;
  store: EntityStore | null;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ offeredCost: "", coverLetter: "" });
  const [errors, setErrors] = useState<ReturnType<typeof validateApply>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const coverId = useId();
  if (job.author.profileId === member.profileId)
    return (
      <div className="actions">
        <Link className="btn" href={`/job/${id}/applications`}>
          <Icon name="users" />
          View applicants
        </Link>
        {store && (
          <OwnerTools
            noun="job"
            edit={`/job-postings/${id}/edit`}
            remove={async () => {
              await removeJobPosting(store, member.session, member.origin, id);
              router.push("/jobs");
            }}
          />
        )}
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
        <button
          type="button"
          className="btn"
          onClick={() => {
            setOpen(true);
          }}
        >
          Apply for this job
        </button>
      </div>
    );
  // The button names the exact amount that will be serialized.
  const bid = readMoney(form.offeredCost, moneyBounds.bid);
  return (
    <form
      className="stack"
      noValidate
      aria-label="Apply for this job"
      onSubmit={asyncEvent(async (e) => {
        e.preventDefault();
        const next = validateApply(form);
        setErrors(next);
        if (Object.keys(next).length) return;
        setBusy(true);
        setMessage("");
        try {
          const jobs = await import("@/browser/jobs");
          await jobs.apply(member.session, member.origin, id, form);
          // The feed shows the application on Back without a re-read. Only the applied flag
          // changes: a vote or count that changed meanwhile is kept.
          store?.adjust("job", id, { type: "applied" });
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
      })}
    >
      <FormField
        label="Your price (USD)"
        name="offeredCost"
        inputMode="decimal"
        hint={amountHint(form.offeredCost, moneyBounds.bid, "Your bid")}
        value={form.offeredCost}
        error={errors.offeredCost}
        onChange={(e) => {
          setForm({ ...form, offeredCost: e.target.value });
        }}
      />
      <div className="field">
        <label htmlFor={coverId}>Message to the hirer (optional)</label>
        <textarea
          id={coverId}
          maxLength={1000}
          dir="auto"
          value={form.coverLetter}
          aria-invalid={errors.coverLetter ? true : undefined}
          onChange={(e) => {
            setForm({ ...form, coverLetter: e.target.value });
          }}
        />
        {errors.coverLetter && (
          <span className="field-error">{errors.coverLetter}</span>
        )}
      </div>
      <div className="between divide">
        <button
          type="button"
          className="tool"
          onClick={() => {
            setOpen(false);
          }}
        >
          Cancel
        </button>
        <button
          type="submit"
          className="btn"
          disabled={busy}
          aria-busy={busy || undefined}
        >
          {busy ? "Sending…" : "Send application"}
          {bid.ok && !busy && ` for ${bid.display}`}
        </button>
      </div>
      <p role="alert" className={message ? "alert" : undefined}>
        {message}
      </p>
    </form>
  );
}

export function QuestionForm({ id, self }: { id: string; self: string }) {
  return (
    <CommentForm parent={{ kind: "job", id }} self={self} copy={questionCopy} />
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
  const { member, session, api } = useViewer();
  const { store, value: job } = useEntity("job", id);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const net = job ? job.upvotes - job.downvotes : votes;
  async function vote(direction: "up" | "down") {
    if (!member || !session || !job || !store || busy) return;
    setBusy(true);
    setNotice("");
    try {
      await voteJobPosting(store, session, api, job, direction);
    } catch (error) {
      const { describeFailure } = await import("@/browser/failures");
      setNotice(describeFailure(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {job && <MediaGallery media={job.media} limit={10} />}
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

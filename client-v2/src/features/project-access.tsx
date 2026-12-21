"use client";
import { asyncEvent } from "@/features/async-event";
import { useEffect, useState } from "react";
import type { Access } from "@/browser/coordinator";
import type { Outcome } from "@/browser/project-store";
import { Card } from "@/design-system/records";
import { Button, Field } from "@/design-system/controls";
import { ProjectChat } from "./project-chat";
import Link from "next/link";
import {
  formatDay,
  formatMoney,
  nextStep,
  paymentLabel,
  statusLabel,
} from "@/contracts/job";
import { useAccess, useAttempt } from "./access";
import { withReturn } from "@/contracts/return-to";
import { AccountProblem } from "./account/status";
import { useHere } from "./member-gate";

const info = {
  onboarding: "Complete your profile before opening this project.",
  verify: "Verify your email before opening this project.",
  conflict: "Your account could not be matched to a profile.",
  denied: "You cannot open this project.",
  reauth: "Your session has expired. Sign in again.",
  unavailable: "We could not confirm your account.",
  checking: "Checking access…",
  offline: "Could not load the project.",
  missing: "Project not found or no longer available.",
  configuration: "Sign-in is unavailable on this site.",
};
type Ready = Extract<Access, { kind: "ready" }>;
type Loaded = Extract<Outcome, { kind: "ready" }>;

/** C21 lifecycle: each role sees only its own next step (Start → Submit → Approve). */
function ProjectProgress({
  access,
  project,
  onChange,
}: {
  access: Ready;
  project: Loaded;
  onChange: (next: Loaded) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const status = project.status;
  const step = nextStep(status, project.role);
  return (
    <section className="paper" aria-labelledby="progress">
      <h2 id="progress">Work progress</h2>
      <p>{statusLabel(project.status)}</p>
      {status === "PendingClientApproval" && project.role === "Worker" && (
        <p>Waiting for the hirer to approve the completed work.</p>
      )}
      {step && (
        <Button
          disabled={busy}
          onClick={asyncEvent(async () => {
            setBusy(true);
            setMessage("");
            try {
              const { advanceProject } = await import("@/browser/jobs");
              const next = await advanceProject(
                access.session,
                access.origin,
                project.id,
                step.status,
                access.profileId,
              );
              // The PATCH returns the whole JobResponse: adopt its payment and dates too.
              onChange(
                next.id === project.id
                  ? { ...project, ...next }
                  : { ...project, status: next.status },
              );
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
          {busy ? "Updating…" : step.label}
        </Button>
      )}
      <p role="alert">{message}</p>
    </section>
  );
}
/** C21 facts from JobResponse: payment is the API's isPaid flag, never a policy sentence. */
function ProjectFacts({ project }: { project: Loaded }) {
  const other = project.role === "Hirer" ? "Worker" : "Hirer";
  return (
    <>
      {project.description && (
        <p className="eb-prose" dir="auto">
          {project.description}
        </p>
      )}
      <p>Agreed price · {formatMoney(project.actualCost)}</p>
      <p>Payment · {paymentLabel(project.paid)}</p>
      <p>
        Started ·{" "}
        {project.startedAt ? formatDay(project.startedAt) : "Not started yet"}
      </p>
      {project.endedAt && <p>Ended · {formatDay(project.endedAt)}</p>}
      <p>
        {other} ·{" "}
        {project.other.profileId ? (
          <Link href={"/profile/" + project.other.profileId}>
            <bdi>{project.other.name}</bdi>
          </Link>
        ) : (
          <bdi>{project.other.name}</bdi>
        )}
      </p>
    </>
  );
}
function Authorized({ access, id }: { access: Ready; id: string }) {
  const [result, set] = useState<Outcome>();
  useEffect(() => {
    let active = true;
    void access.projects
      .load(id)
      .then((value) => {
        if (active && !access.session.signal.aborted) set(value);
      })
      .catch(() => {
        if (active && !access.session.signal.aborted) set({ kind: "offline" });
      });
    return () => {
      active = false;
    };
  }, [access, id]);
  if (!result) return <p role="status">Opening project…</p>;
  if (result.kind !== "ready") return <p role="status">{info[result.kind]}</p>;
  return (
    <>
      <Card
        headingLevel={2}
        heading={result.title}
        eyebrow={result.role}
        meta={`${result.area} · ${statusLabel(result.status)}`}
      >
        <ProjectFacts project={result} />
      </Card>
      <ProjectProgress access={access} project={result} onChange={set} />
      <ProjectChat project={result} access={access} />
    </>
  );
}
export function ProjectAccess({ id }: { id: string }) {
  const access = useAccess();
  const { pending, message, attempt } = useAttempt();
  // Completion links return to exactly this project address, query and fragment (J19).
  const address = useHere();
  const here = address.startsWith("/my-jobs/") ? address : "/my-jobs/" + id;
  if (access.kind === "checking")
    return (
      <div className="paper" role="status">
        {info[access.kind]}
      </div>
    );
  if (access.kind === "configuration")
    return (
      <div className="paper">
        <AccountProblem access={access} />
      </div>
    );
  return (
    <>
      {access.kind === "guest" ? (
        <form
          method="post"
          className="paper sign-in"
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            void attempt((a) =>
              a.email(
                String(data.get("email")).trim(),
                String(data.get("password")),
              ),
            );
          }}
        >
          <h2>Sign in to your project</h2>
          <p>Only the hirer and worker can read this conversation.</p>
          <Field
            label="Email address"
            type="email"
            name="email"
            required
            autoComplete="email"
          />
          <Field
            label="Password"
            type="password"
            name="password"
            required
            autoComplete="current-password"
          />
          <Button disabled={pending} type="submit">
            Sign in
          </Button>
          <Button
            disabled={pending}
            variant="secondary"
            onClick={() => void attempt((a) => a.google())}
          >
            Continue with Google
          </Button>
        </form>
      ) : (
        <>
          {access.kind === "ready" ? (
            <Authorized access={access} key={access.session.key} id={id} />
          ) : (
            <p role="status">{info[access.kind]}</p>
          )}
          <div className="engagement">
            {access.kind === "onboarding" && (
              <Link className="btn" href={withReturn("/onboarding", here)}>
                Complete your profile
              </Link>
            )}
            {access.kind === "verify" && (
              <Link className="btn" href={withReturn("/verify-email", here)}>
                Verify your email
              </Link>
            )}
            {access.kind === "verify" && (
              <Button
                disabled={pending}
                onClick={() =>
                  void attempt((a) => a.verify(), "Verification email sent.")
                }
              >
                Resend verification
              </Button>
            )}
            <Button
              variant="secondary"
              disabled={pending}
              onClick={() => void attempt((a) => a.refresh())}
            >
              Check access again
            </Button>
          </div>
        </>
      )}
      <p role="status">{message}</p>
    </>
  );
}

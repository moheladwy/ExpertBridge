"use client";
import { useEffect, useRef, useState } from "react";
import type { Access } from "@/browser/coordinator";
import type { watchAccess } from "@/browser/firebase";
import type { Outcome } from "@/browser/project-store";
import { Card } from "@/design-system/records";
import { Button, Field } from "@/design-system/controls";
import { ProjectChat } from "./project-chat";

type Actions = ReturnType<typeof watchAccess>;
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
        meta={`${result.area} · ${result.status}`}
      >
        <p>Agreed price · ${result.actualCost}</p>
        <p>Only the platform can verify payment.</p>
      </Card>
      <ProjectChat project={result} access={access} />
    </>
  );
}
export function ProjectAccess({ id }: { id: string }) {
  const [access, set] = useState<Access | { kind: "configuration" }>({
    kind: "checking",
  });
  const actions = useRef<Actions | null>(null);
  const [pending, busy] = useState(false);
  const [message, say] = useState("");
  useEffect(() => {
    let active = true;
    import("@/browser/firebase")
      .then(({ watchAccess }) => {
        if (active)
          actions.current = watchAccess((state) => {
            if (active) {
              set(state);
              say("");
            }
          });
      })
      .catch(() => {
        if (active) set({ kind: "configuration" });
      });
    return () => {
      active = false;
      actions.current?.dispose();
      actions.current = null;
    };
  }, []);
  async function attempt(work: (a: Actions) => Promise<unknown>, success = "") {
    if (!actions.current || pending) return;
    busy(true);
    say("");
    try {
      await work(actions.current);
      say(success);
    } catch {
      say("Could not complete this request. Check your details and try again.");
    } finally {
      busy(false);
    }
  }
  if (access.kind === "checking" || access.kind === "configuration")
    return (
      <div className="paper" role="status">
        {info[access.kind]}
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
            <Button
              variant="secondary"
              disabled={pending}
              onClick={() => void attempt((a) => a.logout())}
            >
              Sign out
            </Button>
          </div>
        </>
      )}
      <p role="status">{message}</p>
    </>
  );
}

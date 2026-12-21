"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { formatMoney, type Offer } from "@/contracts/job";
import { MemberGate, type Member } from "../member-gate";
import { ago } from "../posts/post-card";

type Box = "received" | "sent";

function Inbox({ member }: { member: Member }) {
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const box: Box = params.get("tab") === "sent" ? "sent" : "received";
  const [state, set] = useState<
    | { kind: "loading" }
    | { kind: "ok"; box: Box; rows: Offer[] }
    | { kind: "error" }
  >({
    kind: "loading",
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const load = useCallback(async () => {
    try {
      const jobs = await import("@/browser/jobs");
      set({
        kind: "ok",
        box,
        rows: await jobs.offers(member.session, member.origin, box),
      });
    } catch {
      set({ kind: "error" });
    }
  }, [member, box]);
  useEffect(() => {
    const frame = requestAnimationFrame(() => void load());
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [load]);
  async function act(
    offer: Offer,
    action: "accepted" | "declined" | "withdraw",
  ) {
    setBusy(offer.id);
    setMessage("");
    try {
      const jobs = await import("@/browser/jobs");
      if (action === "withdraw")
        await jobs.withdrawOffer(member.session, member.origin, offer.id);
      else
        await jobs.decideOffer(member.session, member.origin, offer.id, action);
      setMessage(
        action === "accepted"
          ? "Offer accepted. Your project is in My jobs."
          : action === "declined"
            ? "Offer declined."
            : "Offer withdrawn.",
      );
    } catch (error) {
      const { failureCopy, ApiFailure } = await import("@/browser/api");
      setMessage(
        error instanceof ApiFailure
          ? failureCopy[error.kind]
          : failureCopy.unavailable,
      );
    } finally {
      // Always re-read: the latest server state decides which actions remain.
      await load();
      setBusy(null);
    }
  }
  const rows = state.kind === "ok" && state.box === box ? state.rows : null;
  return (
    <div className="layout">
      <div className="stack airy">
        <div className="headingline">
          <h1>Offers</h1>
        </div>
        <nav className="tabs" aria-label="Offer folders">
          {(["received", "sent"] as const).map((b) => (
            <Link
              key={b}
              className={b === box ? "tab selected" : "tab"}
              aria-current={b === box ? "page" : undefined}
              href={b === "received" ? path : path + "?tab=sent"}
              replace
            >
              {b === "received" ? "Received" : "Sent"}
            </Link>
          ))}
        </nav>
        <p role="status" className={message ? "note" : undefined}>
          {message}
        </p>
        {state.kind === "error" ? (
          <div className="stack card">
            <p>Offers could not load.</p>
            <button
              type="button"
              className="btn outline"
              onClick={() => void load()}
            >
              Try again
            </button>
          </div>
        ) : !rows ? (
          <p role="status" className="muted">
            Loading offers…
          </p>
        ) : rows.length === 0 ? (
          <p className="stack card muted">
            {box === "received"
              ? "No offers received yet."
              : "You haven’t sent any offers."}
          </p>
        ) : (
          rows.map((offer) => {
            const who = box === "received" ? offer.author : offer.worker;
            return (
              <article
                className="stack card"
                key={offer.id}
                aria-labelledby={"offer-" + offer.id}
              >
                <div className="between">
                  <div className="by">
                    <span className="avatar" aria-hidden="true">
                      {who.initials || "?"}
                    </span>
                    <div>
                      <b>
                        <bdi>{who.name}</bdi>
                      </b>
                      <small>
                        {box === "received" ? "Received" : "Sent"}{" "}
                        {offer.createdAt ? ago(offer.createdAt) : ""}
                      </small>
                    </div>
                  </div>
                  <span className="chip">
                    {offer.state === "pending"
                      ? "Pending"
                      : offer.state === "accepted"
                        ? "Accepted"
                        : "Declined"}
                  </span>
                </div>
                <h2 className="eb-h3" id={"offer-" + offer.id} dir="auto">
                  {offer.title}
                </h2>
                <div className="row eb-meta">
                  <b className="mono">{formatMoney(offer.budget)}</b>
                  <bdi>{offer.area}</bdi>
                </div>
                <p className="eb-prose" dir="auto">
                  {offer.description}
                </p>
                {offer.state === "pending" && box === "received" && (
                  <div className="actions">
                    <button
                      type="button"
                      className="btn"
                      disabled={busy !== null}
                      onClick={() => void act(offer, "accepted")}
                    >
                      Accept offer
                    </button>
                    <button
                      type="button"
                      className="btn outline"
                      disabled={busy !== null}
                      onClick={() => void act(offer, "declined")}
                    >
                      Decline
                    </button>
                  </div>
                )}
                {offer.state === "pending" && box === "sent" && (
                  <div className="actions">
                    <button
                      type="button"
                      className="btn outline"
                      disabled={busy !== null}
                      onClick={() => void act(offer, "withdraw")}
                    >
                      Withdraw offer
                    </button>
                  </div>
                )}
                {offer.state === "accepted" && (
                  <Link className="action" href="/my-jobs">
                    Open my jobs
                  </Link>
                )}
              </article>
            );
          })
        )}
      </div>
      <aside className="stack airy">
        <section className="stack card">
          <h2 className="eb-h3">After you accept</h2>
          <p className="muted">
            Start work, share updates and submit your project for review in My
            jobs.
          </p>
          <button
            type="button"
            className="btn outline"
            onClick={() => {
              router.push("/my-jobs");
            }}
          >
            Open my jobs
          </button>
        </section>
      </aside>
    </div>
  );
}

export function Offers() {
  return (
    <MemberGate title="Offers">
      {(member) => <Inbox member={member} />}
    </MemberGate>
  );
}

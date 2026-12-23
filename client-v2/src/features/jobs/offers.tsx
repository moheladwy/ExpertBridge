"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  formatMoney,
  offerFolder,
  type Offer,
  type OfferFolder,
} from "@/contracts/job";
import { MemberGate, type Member } from "../member-gate";
import { ago } from "../posts/post-card";

type Box = OfferFolder;
type Folder =
  { kind: "loading" } | { kind: "ok"; rows: Offer[] } | { kind: "error" };
const boxes: Box[] = ["sent", "received"];
function nextRead(reads: Map<Box, number>, box: Box) {
  const next = (reads.get(box) ?? 0) + 1;
  reads.set(box, next);
  return next;
}
const folderOf = (folders: Record<Box, Folder>, box: Box) =>
  box === "sent" ? folders.sent : folders.received;
const changed =
  "This offer changed since the list loaded. Its latest status is shown.";

function Inbox({ member }: { member: Member }) {
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const box = offerFolder(params.get("tab"));
  // Each folder has its own state and request sequence, so a slow response for one
  // folder can never overwrite the other or a newer response for itself.
  const [folders, setFolders] = useState<Record<Box, Folder>>({
    sent: { kind: "loading" },
    received: { kind: "loading" },
  });
  const reads = useRef(new Map<Box, number>());
  const [busy, setBusy] = useState<string | null>(null);
  const acting = useRef(false);
  const [message, setMessage] = useState("");
  const read = useCallback(
    async (b: Box): Promise<Folder> => {
      try {
        const jobs = await import("@/browser/jobs");
        return {
          kind: "ok",
          rows: await jobs.offers(member.session, member.origin, b),
        };
      } catch {
        return { kind: "error" };
      }
    },
    [member],
  );
  const load = useCallback(
    async (b: Box) => {
      const mine = nextRead(reads.current, b);
      const next = await read(b);
      if (mine === reads.current.get(b))
        setFolders((all) => ({ ...all, [b]: next }));
      return next;
    },
    [read],
  );
  useEffect(() => {
    let live = true;
    const frame = requestAnimationFrame(() => {
      for (const b of boxes) {
        const mine = nextRead(reads.current, b);
        void read(b).then((next) => {
          if (live && mine === reads.current.get(b))
            setFolders((all) => ({ ...all, [b]: next }));
        });
      }
    });
    return () => {
      live = false;
      cancelAnimationFrame(frame);
    };
  }, [read]);

  async function act(offer: Offer, action: "accept" | "decline" | "withdraw") {
    if (acting.current) return;
    acting.current = true;
    const from: Box = action === "withdraw" ? "sent" : "received";
    setBusy(offer.id);
    setMessage("");
    try {
      // Revalidate: act only on an offer the server still reports as pending.
      const fresh = await load(from);
      const row =
        fresh.kind === "ok" ? fresh.rows.find((o) => o.id === offer.id) : null;
      if (!row || row.state !== "pending") {
        setMessage(
          fresh.kind === "ok"
            ? changed
            : "We could not confirm this offer. Try again.",
        );
        return;
      }
      const jobs = await import("@/browser/jobs");
      if (action === "accept") {
        const { projectId } = await jobs.acceptOffer(
          member.session,
          member.origin,
          offer.id,
        );
        if (projectId) {
          router.push("/my-jobs/" + projectId);
          return;
        }
        setMessage("Offer accepted. Your project is in My jobs.");
      } else if (action === "decline") {
        await jobs.declineOffer(member.session, member.origin, offer.id);
        setMessage("Offer declined.");
      } else {
        await jobs.withdrawOffer(member.session, member.origin, offer.id);
        setMessage("Offer withdrawn.");
      }
      await load(from);
    } catch (error) {
      const { failureCopy, ApiFailure } = await import("@/browser/api");
      setMessage(
        error instanceof ApiFailure
          ? failureCopy[error.kind]
          : failureCopy.unavailable,
      );
      await load(from);
    } finally {
      acting.current = false;
      setBusy(null);
    }
  }
  const state = folderOf(folders, box);
  return (
    <div className="layout">
      <div className="stack airy">
        <div className="headingline">
          <h1>Offers</h1>
        </div>
        <nav className="tabs" aria-label="Offer folders">
          {boxes.map((b) => {
            const f = folderOf(folders, b);
            return (
              <Link
                key={b}
                className={b === box ? "tab selected" : "tab"}
                aria-current={b === box ? "page" : undefined}
                href={b === "sent" ? path : path + "?tab=received"}
                replace
              >
                {b === "received" ? "Received" : "Sent"}
                {f.kind === "ok" && ` (${f.rows.length})`}
              </Link>
            );
          })}
        </nav>
        <p role="status" className={message ? "note" : undefined}>
          {message}
        </p>
        {state.kind === "error" ? (
          <div className="stack card">
            <p>
              {box === "received" ? "Received" : "Sent"} offers could not load.
            </p>
            <button
              type="button"
              className="btn outline"
              onClick={() => void load(box)}
            >
              Try again
            </button>
          </div>
        ) : state.kind === "loading" ? (
          <p role="status" className="muted">
            Loading offers…
          </p>
        ) : state.rows.length === 0 ? (
          <p className="stack card muted">
            {box === "received"
              ? "No offers received yet."
              : "You haven’t sent any offers."}
          </p>
        ) : (
          state.rows.map((offer) => {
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
                      aria-busy={busy === offer.id || undefined}
                      onClick={() => void act(offer, "accept")}
                    >
                      Accept offer
                    </button>
                    <button
                      type="button"
                      className="btn outline"
                      disabled={busy !== null}
                      onClick={() => void act(offer, "decline")}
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
                {offer.state === "accepted" &&
                  (offer.jobId ? (
                    <Link className="action" href={"/my-jobs/" + offer.jobId}>
                      Open the project
                    </Link>
                  ) : (
                    <Link className="action" href="/my-jobs">
                      Open my jobs
                    </Link>
                  ))}
              </article>
            );
          })
        )}
      </div>
      <aside className="stack airy">
        <section className="stack card">
          <h2 className="eb-h3">After you accept</h2>
          <p className="muted">
            Accepting opens the new project. Start work, share updates and
            submit it for review in My jobs.
          </p>
          <Link className="btn outline" href="/my-jobs">
            Open my jobs
          </Link>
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

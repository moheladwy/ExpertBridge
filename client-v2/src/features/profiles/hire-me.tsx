"use client";
import { asyncEvent } from "@/features/async-event";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { withReturn } from "@/contracts/return-to";
import { isAsciiDecimal } from "@/contracts/decimal";
import { useAccess } from "../access";
import { FormField } from "../account/field";

/** Viewer layer for C14: own-profile redirect and the "Hire me" offer form. */
export function HireMe({
  profileId,
  name,
}: {
  profileId: string;
  name: string;
}) {
  const access = useAccess();
  const router = useRouter();
  const own = access.kind === "ready" && access.profileId === profileId;
  useEffect(() => {
    if (own) router.replace("/profile");
  }, [own, router]);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({
    title: "",
    description: "",
    area: "",
    budget: "",
  });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [sent, setSent] = useState(false);
  const descId = useId();
  if (access.kind === "checking" || own) return null;
  if (access.kind !== "ready")
    return (
      <Link
        className="btn"
        href={withReturn("/login", "/profile/" + profileId)}
      >
        Hire me
      </Link>
    );
  if (sent)
    return (
      <p className="note" role="status">
        Offer sent.{" "}
        <Link className="action" href="/offers?tab=sent">
          View sent offers
        </Link>
      </p>
    );
  if (!open)
    return (
      <button
        type="button"
        className="btn"
        onClick={() => {
          setOpen(true);
        }}
      >
        Hire me
      </button>
    );
  return (
    <form
      className="stack eb-offer"
      noValidate
      aria-label={"Send an offer to " + name}
      onSubmit={asyncEvent(async (e) => {
        e.preventDefault();
        setMessage("");
        if (
          !form.title.trim() ||
          !form.description.trim() ||
          !form.area.trim() ||
          !isAsciiDecimal(form.budget.trim(), 7)
        ) {
          setMessage(
            "Fill in every field. The budget is a number from $0 to $1,000,000.",
          );
          return;
        }
        setBusy(true);
        try {
          const p = await import("@/browser/profiles");
          await p.sendOffer(access.session, access.origin, profileId, form);
          setSent(true);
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
        label="Offer title"
        maxLength={256}
        value={form.title}
        onChange={(e) => {
          setForm({ ...form, title: e.target.value });
        }}
      />
      <div className="field">
        <label htmlFor={descId}>Describe the work</label>
        <textarea
          id={descId}
          maxLength={5000}
          dir="auto"
          value={form.description}
          onChange={(e) => {
            setForm({ ...form, description: e.target.value });
          }}
        />
      </div>
      <div className="split">
        <FormField
          label="Location"
          maxLength={120}
          value={form.area}
          onChange={(e) => {
            setForm({ ...form, area: e.target.value });
          }}
        />
        <FormField
          label="Budget (USD)"
          inputMode="decimal"
          value={form.budget}
          onChange={(e) => {
            setForm({ ...form, budget: e.target.value });
          }}
        />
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
          {busy ? "Sending…" : "Send offer"}
        </button>
      </div>
      <p role="alert" className={message ? "alert" : undefined}>
        {message}
      </p>
    </form>
  );
}

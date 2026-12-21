"use client";
import { asyncEvent } from "@/features/async-event";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { withReturn } from "@/contracts/return-to";
import {
  AREA_MAX,
  OFFER_DESCRIPTION_MAX,
  OFFER_TITLE_MAX,
  validateOffer,
  type OfferErrors,
} from "@/contracts/job";
import { amountHint, moneyBounds, readMoney } from "@/contracts/money";
import { useAccess } from "../access";
import { FormField } from "../account/field";

// CreateJobOfferRequest requires a location ID no API exposes (#467); the typed location is
// sent unchanged and never replaced with an invented ID, so the API may refuse the offer.
const offerRejected =
  "ExpertBridge did not accept this offer. Direct offers are currently refused for typed locations; your details are still here.";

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
  const [errors, setErrors] = useState<OfferErrors>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [sent, setSent] = useState(false);
  const descId = useId();
  const budget = readMoney(form.budget, moneyBounds.offer);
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
        const next = validateOffer(form);
        setErrors(next);
        if (Object.keys(next).length) {
          setMessage("Check the highlighted fields.");
          return;
        }
        setBusy(true);
        try {
          const jobs = await import("@/browser/jobs");
          await jobs.sendOffer(access.session, access.origin, profileId, form);
          setSent(true);
        } catch (error) {
          const { failureCopy, ApiFailure } = await import("@/browser/api");
          setMessage(
            !(error instanceof ApiFailure)
              ? failureCopy.unavailable
              : error.kind === "invalid"
                ? offerRejected
                : failureCopy[error.kind],
          );
        } finally {
          setBusy(false);
        }
      })}
    >
      <FormField
        label="Offer title"
        maxLength={OFFER_TITLE_MAX}
        value={form.title}
        error={errors.title}
        onChange={(e) => {
          setForm({ ...form, title: e.target.value });
        }}
      />
      <div className="field">
        <label htmlFor={descId}>Describe the work</label>
        <textarea
          id={descId}
          maxLength={OFFER_DESCRIPTION_MAX}
          dir="auto"
          value={form.description}
          aria-invalid={errors.description ? true : undefined}
          aria-describedby={errors.description ? descId + "-err" : undefined}
          onChange={(e) => {
            setForm({ ...form, description: e.target.value });
          }}
        />
        {errors.description && (
          <span className="field-error" id={descId + "-err"}>
            {errors.description}
          </span>
        )}
      </div>
      <div className="split">
        <FormField
          label="Location"
          maxLength={AREA_MAX}
          value={form.area}
          error={errors.area}
          onChange={(e) => {
            setForm({ ...form, area: e.target.value });
          }}
        />
        <FormField
          label="Budget (USD)"
          inputMode="decimal"
          hint={amountHint(form.budget, moneyBounds.offer, "Offer")}
          value={form.budget}
          error={errors.budget}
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
          {budget.ok && !busy && ` for ${budget.display}`}
        </button>
      </div>
      <p role="alert" className={message ? "alert" : undefined}>
        {message}
      </p>
    </form>
  );
}

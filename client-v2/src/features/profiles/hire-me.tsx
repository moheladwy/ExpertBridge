"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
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
import type { Member } from "../member-gate";
import {
  ConfirmDiscard,
  draftNote,
  useDraft,
  useLeaveWarning,
} from "../use-draft";

// CreateJobOfferRequest requires a location ID no API exposes (#467); the typed location is
// sent unchanged and never replaced with an invented ID, so the API may refuse the offer.
const offerRejected =
  "ExpertBridge did not accept this offer. Direct offers are currently refused for typed locations; your details are still here.";

const fields = ["title", "description", "area", "budget"] as const;
type OfferForm = Record<(typeof fields)[number], string>;
const blank: OfferForm = { title: "", description: "", area: "", budget: "" };
const isOffer = (value: unknown): value is OfferForm =>
  Boolean(value) &&
  typeof value === "object" &&
  fields.every(
    (field) => typeof (value as Record<string, unknown>)[field] === "string",
  );
const empty = (form: OfferForm) => fields.every((field) => !form[field]);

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
  return <Offer member={access} profileId={profileId} name={name} />;
}

/**
 * The offer form of one member. Offers are private, so unsent text is kept only in this tab's
 * memory for this session (J16, L4): it survives a route retry, never an ambiguous resume
 * (BFCache, lock), another account, a fresh sign-in or logout. While an offer is being sent
 * its fields and Cancel are frozen, so its outcome never clears newer text (L5).
 */
function Offer({
  member,
  profileId,
  name,
}: {
  member: Member;
  profileId: string;
  name: string;
}) {
  const draft = useDraft<OfferForm>({
    name: "offer:" + profileId,
    validate: isOffer,
    sensitive: true,
  });
  const [open, setOpen] = useState(() => draft.restored !== null);
  const [form, setForm] = useState<OfferForm>(() => draft.restored ?? blank);
  const [errors, setErrors] = useState<OfferErrors>({});
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [message, setMessage] = useState("");
  const [sent, setSent] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const descId = useId();
  const budget = readMoney(form.budget, moneyBounds.offer);
  const dirty = !empty(form);
  useLeaveWarning(dirty && !sent, draft.status);
  function update(next: OfferForm) {
    if (sending.current) return;
    setForm(next);
    if (empty(next)) draft.discard();
    else draft.save(next);
  }
  function close() {
    if (sending.current) return;
    draft.discard();
    setForm(blank);
    setErrors({});
    setMessage("");
    setConfirm(false);
    setOpen(false);
  }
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
  const note = draftNote(draft.status, false);
  async function send() {
    if (sending.current) return;
    setMessage("");
    const next = validateOffer(form);
    setErrors(next);
    if (Object.keys(next).length) {
      setMessage("Check the highlighted fields.");
      return;
    }
    sending.current = true;
    setBusy(true);
    try {
      const jobs = await import("@/browser/jobs");
      await jobs.sendOffer(member.session, member.origin, profileId, form);
      draft.discard();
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
      sending.current = false;
      setBusy(false);
    }
  }
  return (
    <form
      className="stack eb-offer"
      noValidate
      aria-label={"Send an offer to " + name}
      onSubmit={(e) => {
        e.preventDefault();
        send().catch(reportError);
      }}
    >
      <FormField
        label="Offer title"
        maxLength={OFFER_TITLE_MAX}
        value={form.title}
        error={errors.title}
        readOnly={busy}
        onChange={(e) => {
          update({ ...form, title: e.target.value });
        }}
      />
      <div className="field">
        <label htmlFor={descId}>Describe the work</label>
        <textarea
          id={descId}
          maxLength={OFFER_DESCRIPTION_MAX}
          dir="auto"
          value={form.description}
          readOnly={busy}
          aria-invalid={errors.description ? true : undefined}
          aria-describedby={errors.description ? descId + "-err" : undefined}
          onChange={(e) => {
            update({ ...form, description: e.target.value });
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
          readOnly={busy}
          onChange={(e) => {
            update({ ...form, area: e.target.value });
          }}
        />
        <FormField
          label="Budget (USD)"
          inputMode="decimal"
          hint={amountHint(form.budget, moneyBounds.offer, "Offer")}
          value={form.budget}
          error={errors.budget}
          readOnly={busy}
          onChange={(e) => {
            update({ ...form, budget: e.target.value });
          }}
        />
      </div>
      {confirm ? (
        <ConfirmDiscard
          busy={busy}
          onKeep={() => {
            setConfirm(false);
          }}
          onDiscard={close}
        />
      ) : (
        <div className="between divide">
          <button
            type="button"
            className="tool"
            disabled={busy}
            onClick={() => {
              if (sending.current) return;
              if (dirty) setConfirm(true);
              else close();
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
      )}
      {draft.status === "failed" && !message && (
        <p className="alert" role="status">
          {note}
        </p>
      )}
      <p role="alert" className={message ? "alert" : undefined}>
        {message}
      </p>
    </form>
  );
}

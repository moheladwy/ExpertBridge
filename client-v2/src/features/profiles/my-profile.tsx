"use client";
import { asyncEvent } from "@/features/async-event";
import { useCallback, useEffect, useId, useState } from "react";
import { Icon } from "@/design-system/identity";
import {
  addSkill,
  toProfileForm,
  unsavedFields,
  validateProfile,
  type OwnProfile,
  type ProfileErrors,
  type ProfileForm,
} from "@/contracts/profile";
import { MemberGate, type Member } from "../member-gate";
import { FormField } from "../account/field";
import { ProfileHeader, Reputation } from "./profile-card";
import { ProfileHistory } from "./history";
import {
  ConfirmDiscard,
  useDraft,
  useLeaveWarning,
  type Draft,
} from "../use-draft";

/** Skills are a list of whole names; commas inside a name are kept. */
function SkillsEditor({
  skills,
  error,
  frozen,
  onChange,
}: {
  skills: string[];
  error?: string;
  /** While a save is checking or writing, the list it is sending cannot change. */
  frozen: boolean;
  onChange: (skills: string[]) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState("");
  const add = () => {
    if (frozen) return;
    const next = addSkill(skills, draft);
    if ("error" in next) {
      setProblem(next.error);
      return;
    }
    setProblem("");
    setDraft("");
    onChange(next.skills);
  };
  const message = problem || error;
  return (
    <fieldset className="field eb-skill-editor">
      <legend>Skills</legend>
      {skills.length ? (
        <ul className="chips eb-chiplist" aria-label="Your skills">
          {skills.map((s) => (
            <li className="chip" key={s}>
              <bdi>{s}</bdi>
              <button
                type="button"
                className="tool"
                aria-label={"Remove skill: " + s}
                disabled={frozen}
                onClick={() => {
                  onChange(skills.filter((x) => x !== s));
                }}
              >
                <Icon name="x" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">No skills listed yet.</p>
      )}
      <div className="eb-skill-add">
        <label htmlFor={id} className="eb-visually-hidden">
          Add a skill
        </label>
        <input
          id={id}
          value={draft}
          dir="auto"
          readOnly={frozen}
          aria-invalid={message ? true : undefined}
          aria-describedby={message ? id + "-error" : undefined}
          onChange={(e) => {
            setDraft(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
        />
        <button
          type="button"
          className="btn outline"
          disabled={frozen}
          onClick={add}
        >
          <Icon name="plus" />
          Add skill
        </button>
      </div>
      {message && (
        <span className="field-error" id={id + "-error"}>
          {message}
        </span>
      )}
    </fieldset>
  );
}

const isProfileForm = (value: unknown): value is ProfileForm => {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<ProfileForm>;
  return (
    typeof v.firstName === "string" &&
    typeof v.lastName === "string" &&
    typeof v.username === "string" &&
    typeof v.jobTitle === "string" &&
    typeof v.bio === "string" &&
    Array.isArray(v.skills) &&
    v.skills.every((s: unknown) => typeof s === "string")
  );
};
/** An unsent profile edit and the saved values it started from. */
type ProfileDraft = { base: ProfileForm; form: ProfileForm };
const isProfileDraft = (value: unknown): value is ProfileDraft =>
  Boolean(value) &&
  typeof value === "object" &&
  isProfileForm((value as ProfileDraft).base) &&
  isProfileForm((value as ProfileDraft).form);
const sameSkills = (a: string[], b: string[]) =>
  JSON.stringify(a) === JSON.stringify(b);
const sameForm = (a: ProfileForm, b: ProfileForm) =>
  a.firstName === b.firstName &&
  a.lastName === b.lastName &&
  a.username === b.username &&
  a.jobTitle === b.jobTitle &&
  a.bio === b.bio &&
  sameSkills(a.skills, b.skills);
/** Only the fields the owner changed come back over the current saved values. */
function restoreDraft(
  { base, form }: ProfileDraft,
  current: ProfileForm,
): ProfileForm {
  return {
    ...current,
    firstName:
      form.firstName !== base.firstName ? form.firstName : current.firstName,
    lastName:
      form.lastName !== base.lastName ? form.lastName : current.lastName,
    username:
      form.username !== base.username ? form.username : current.username,
    jobTitle:
      form.jobTitle !== base.jobTitle ? form.jobTitle : current.jobTitle,
    bio: form.bio !== base.bio ? form.bio : current.bio,
    skills: sameSkills(form.skills, base.skills) ? current.skills : form.skills,
  };
}
const profileDraft = "profile-edit";

function Editor({
  member,
  profile,
  draft,
  restored,
  done,
}: {
  member: Member;
  profile: OwnProfile;
  /** Unsent edits are private: kept in this session's memory only (J16, L4). */
  draft: Draft<ProfileDraft>;
  /** The unsent edit to continue, if this editor reopens one. */
  restored: ProfileDraft | null;
  done: (p: OwnProfile | null, unsaved?: string[]) => void;
}) {
  const [base] = useState(() => toProfileForm(profile));
  const [form, setForm] = useState<ProfileForm>(() =>
    restored ? restoreDraft(restored, base) : base,
  );
  const [errors, setErrors] = useState<ProfileErrors>({});
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [message, setMessage] = useState("");
  const bioId = useId();
  const dirty = !sameForm(form, base);
  useLeaveWarning(dirty, draft.status);
  function update(next: ProfileForm) {
    setForm(next);
    if (sameForm(next, base)) draft.discard();
    else draft.save({ base, form: next });
  }
  // From the username lookup until the write settles, every field and chip is frozen: the
  // values on screen are exactly the values being checked and sent, so no edit is lost to,
  // or overwritten by, a submission that started earlier.
  const set =
    (k: Exclude<keyof ProfileForm, "skills">) =>
    (e: { target: { value: string } }) => {
      if (busy) return;
      update({ ...form, [k]: e.target.value });
    };
  return (
    <form
      className="stack card"
      noValidate
      aria-label="Edit profile"
      aria-busy={busy || undefined}
      onSubmit={asyncEvent(async (e) => {
        e.preventDefault();
        // The form locks before the username lookup: one lookup and one write at a time.
        if (busy) return;
        const next = validateProfile(form, profile);
        setMessage("");
        setErrors(next);
        if (Object.keys(next).length) return;
        setBusy(true);
        const sent = form;
        try {
          const p = await import("@/browser/profiles");
          const username = sent.username.trim();
          if (username && username !== profile.username) {
            const free = await p
              .usernameAvailable(member.session, member.origin, username)
              .catch(() => null);
            if (free === null) {
              setMessage(
                "We couldn’t check whether that username is free. Try again.",
              );
              return;
            }
            if (!free) {
              setErrors({ username: "That username is taken." });
              return;
            }
          }
          const saved = await p.updateProfile(
            member.session,
            member.origin,
            sent,
            undefined,
            base,
          );
          draft.discard();
          done(saved, unsavedFields(sent, saved, base));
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
      <h2>Edit profile</h2>
      <div className="split">
        <FormField
          label="First name"
          autoComplete="given-name"
          readOnly={busy}
          value={form.firstName}
          error={errors.firstName}
          onChange={set("firstName")}
        />
        <FormField
          label="Last name"
          autoComplete="family-name"
          readOnly={busy}
          value={form.lastName}
          error={errors.lastName}
          onChange={set("lastName")}
        />
      </div>
      <div className="split">
        <FormField
          label="Username"
          autoComplete="username"
          readOnly={busy}
          value={form.username}
          error={errors.username}
          onChange={set("username")}
        />
        <FormField
          label="Job title"
          readOnly={busy}
          value={form.jobTitle}
          error={errors.jobTitle}
          onChange={set("jobTitle")}
        />
      </div>
      <div className="field">
        <label htmlFor={bioId}>Bio</label>
        <textarea
          id={bioId}
          maxLength={5000}
          dir="auto"
          readOnly={busy}
          value={form.bio}
          aria-invalid={errors.bio ? true : undefined}
          aria-describedby={errors.bio ? bioId + "-error" : undefined}
          onChange={set("bio")}
        />
        {errors.bio && (
          <span className="field-error" id={bioId + "-error"}>
            {errors.bio}
          </span>
        )}
      </div>
      <SkillsEditor
        skills={form.skills}
        error={errors.skills}
        frozen={busy}
        onChange={(skills) => {
          if (busy) return;
          update({ ...form, skills });
        }}
      />
      {confirm ? (
        <ConfirmDiscard
          busy={busy}
          onKeep={() => {
            setConfirm(false);
          }}
          onDiscard={() => {
            if (busy) return;
            draft.discard();
            done(null);
          }}
        />
      ) : (
        <div className="between divide">
          <button
            type="button"
            className="tool"
            disabled={busy}
            onClick={() => {
              if (busy) return;
              if (dirty) setConfirm(true);
              else done(null);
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
            {busy ? "Saving…" : "Save profile"}
          </button>
        </div>
      )}
      <p role="alert" className={message ? "alert" : undefined}>
        {message}
      </p>
    </form>
  );
}

function Mine({ member }: { member: Member }) {
  const [profile, setProfile] = useState<OwnProfile | null>(null);
  const [failed, setFailed] = useState(false);
  const draft = useDraft<ProfileDraft>({
    name: profileDraft,
    validate: isProfileDraft,
    sensitive: true,
  });
  // An unsent edit (kept across a route retry) reopens the editor, once.
  const [pending, setPending] = useState(draft.restored);
  const [editing, setEditing] = useState(() => draft.restored !== null);
  const [saved, setSaved] = useState<string[] | null>(null);
  const load = useCallback(async () => {
    try {
      const p = await import("@/browser/profiles");
      setProfile(await p.ownProfile(member.session, member.origin));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [member]);
  useEffect(() => {
    const frame = requestAnimationFrame(() => void load());
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [load]);
  if (failed)
    return (
      <section className="stack card">
        <p role="alert" className="alert">
          Your profile could not load.
        </p>
        <button type="button" className="btn" onClick={() => void load()}>
          Try again
        </button>
      </section>
    );
  if (!profile) return <p role="status">Loading your profile…</p>;
  return (
    <div className="layout">
      <div className="stack airy">
        <ProfileHeader
          profile={profile}
          action={
            !editing && (
              <button
                type="button"
                className="btn outline"
                onClick={() => {
                  setEditing(true);
                  setSaved(null);
                }}
              >
                Edit profile
              </button>
            )
          }
        />
        {saved &&
          (saved.length ? (
            <p className="alert" role="alert">
              Saved, but these changes didn’t apply: {saved.join(", ")}. The
              profile shows what is stored.
            </p>
          ) : (
            <p className="note" role="status">
              Profile saved.
            </p>
          ))}
        {editing ? (
          <Editor
            member={member}
            profile={profile}
            draft={draft}
            restored={pending}
            done={(p, unsaved) => {
              setPending(null);
              if (p) {
                setProfile(p);
                setSaved(unsaved ?? []);
              }
              setEditing(false);
            }}
          />
        ) : (
          <ProfileHistory profile={profile} />
        )}
      </div>
      <Reputation profile={profile} />
    </div>
  );
}

export function MyProfile() {
  return (
    <MemberGate title="My profile">
      {(member) => <Mine member={member} />}
    </MemberGate>
  );
}

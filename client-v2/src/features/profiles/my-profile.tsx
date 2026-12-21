"use client";
import { asyncEvent } from "@/features/async-event";
import { useCallback, useEffect, useId, useState } from "react";
import {
  validateProfile,
  type OwnProfile,
  type ProfileErrors,
  type ProfileForm,
} from "@/contracts/profile";
import { MemberGate, type Member } from "../member-gate";
import { FormField } from "../account/field";
import { ProfileHeader, Reputation } from "./profile-card";
import { ProfileHistory } from "./history";

const toForm = (p: OwnProfile): ProfileForm => ({
  firstName: p.firstName,
  lastName: p.lastName,
  username: p.username,
  jobTitle: p.jobTitle,
  phoneNumber: p.phoneNumber,
  bio: p.bio,
  skills: p.skills.join(", "),
});

function Editor({
  member,
  profile,
  done,
}: {
  member: Member;
  profile: OwnProfile;
  done: (p: OwnProfile | null) => void;
}) {
  const [form, setForm] = useState<ProfileForm>(() => toForm(profile));
  const [errors, setErrors] = useState<ProfileErrors>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const bioId = useId();
  const set = (k: keyof ProfileForm) => (e: { target: { value: string } }) => {
    setForm({ ...form, [k]: e.target.value });
  };
  return (
    <form
      className="stack card"
      noValidate
      aria-label="Edit profile"
      onSubmit={asyncEvent(async (e) => {
        e.preventDefault();
        const next = validateProfile(form);
        setMessage("");
        if (
          !next.username &&
          form.username.trim() &&
          form.username.trim() !== profile.username
        ) {
          const p = await import("@/browser/profiles");
          const free = await p
            .usernameAvailable(
              member.session,
              member.origin,
              form.username.trim(),
            )
            .catch(() => true);
          if (!free) next.username = "That username is taken.";
        }
        setErrors(next);
        if (Object.keys(next).length) return;
        setBusy(true);
        try {
          const p = await import("@/browser/profiles");
          done(await p.updateProfile(member.session, member.origin, form));
        } catch (error) {
          const { failureCopy, ApiFailure } = await import("@/browser/api");
          setMessage(
            error instanceof ApiFailure
              ? failureCopy[error.kind]
              : failureCopy.unavailable,
          );
          setBusy(false);
        }
      })}
    >
      <h2>Edit profile</h2>
      <div className="split">
        <FormField
          label="First name"
          autoComplete="given-name"
          value={form.firstName}
          error={errors.firstName}
          onChange={set("firstName")}
        />
        <FormField
          label="Last name"
          autoComplete="family-name"
          value={form.lastName}
          error={errors.lastName}
          onChange={set("lastName")}
        />
      </div>
      <div className="split">
        <FormField
          label="Username"
          autoComplete="username"
          value={form.username}
          error={errors.username}
          onChange={set("username")}
        />
        <FormField
          label="Job title"
          value={form.jobTitle}
          error={errors.jobTitle}
          onChange={set("jobTitle")}
        />
      </div>
      <FormField
        label="Phone number"
        type="tel"
        autoComplete="tel"
        hint="Only you can see this."
        value={form.phoneNumber}
        error={errors.phoneNumber}
        onChange={set("phoneNumber")}
      />
      <div className="field">
        <label htmlFor={bioId}>Bio</label>
        <textarea
          id={bioId}
          maxLength={5000}
          dir="auto"
          value={form.bio}
          aria-invalid={errors.bio ? true : undefined}
          onChange={set("bio")}
        />
        {errors.bio && <span className="field-error">{errors.bio}</span>}
      </div>
      <FormField
        label="Skills"
        hint="Separate skills with commas."
        value={form.skills}
        error={errors.skills}
        onChange={set("skills")}
      />
      <div className="between divide">
        <button
          type="button"
          className="tool"
          onClick={() => {
            done(null);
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
      <p role="alert" className={message ? "alert" : undefined}>
        {message}
      </p>
    </form>
  );
}

function Mine({ member }: { member: Member }) {
  const [profile, setProfile] = useState<OwnProfile | null>(null);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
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
                  setSaved(false);
                }}
              >
                Edit profile
              </button>
            )
          }
        />
        {saved && (
          <p className="note" role="status">
            Profile saved.
          </p>
        )}
        {editing ? (
          <Editor
            member={member}
            profile={profile}
            done={(p) => {
              if (p) {
                setProfile(p);
                setSaved(true);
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

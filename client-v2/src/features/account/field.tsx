"use client";
import { useId, type ComponentPropsWithRef } from "react";

/** Account form field from the C24–C25 frames: visible label above a 48px input, inline error. */
export function FormField({
  label,
  error,
  hint,
  ...input
}: ComponentPropsWithRef<"input"> & {
  label: string;
  error?: string;
  hint?: string;
}) {
  const id = useId();
  const hintId = hint ? id + "-hint" : undefined;
  const errorId = error ? id + "-error" : undefined;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        {...input}
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={
          [hintId, errorId].filter(Boolean).join(" ") || undefined
        }
      />
      {hint && <small id={hintId}>{hint}</small>}
      {error && (
        <span className="field-error" id={errorId}>
          {error}
        </span>
      )}
    </div>
  );
}

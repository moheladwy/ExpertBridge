"use client";
import { useId, useState, type ComponentPropsWithRef } from "react";

/**
 * Account form field from the C24–C25 frames: visible label above a 48px input, inline error.
 * Password fields get a keyboard-accessible reveal toggle (legacy LoginPage/SignUpPage).
 */
export function FormField({
  label,
  error,
  hint,
  type,
  ...input
}: ComponentPropsWithRef<"input"> & {
  label: string;
  error?: string;
  hint?: string;
}) {
  const id = useId();
  const [revealed, setRevealed] = useState(false);
  const hintId = hint ? id + "-hint" : undefined;
  const errorId = error ? id + "-error" : undefined;
  const password = type === "password";
  const field = (
    <input
      {...input}
      type={password && revealed ? "text" : type}
      id={id}
      aria-invalid={error ? true : undefined}
      aria-describedby={
        [hintId, errorId].filter(Boolean).join(" ") || undefined
      }
    />
  );
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {password ? (
        <div className="eb-reveal">
          {field}
          {/* The name comes from content, not aria-label, so it never doubles as the field's label. */}
          <button
            type="button"
            className="tool"
            aria-controls={id}
            onClick={() => {
              setRevealed(!revealed);
            }}
          >
            <span aria-hidden="true">{revealed ? "Hide" : "Show"}</span>
            <span className="eb-visually-hidden">
              {`${revealed ? "Hide" : "Show"} ${label.toLowerCase()}`}
            </span>
          </button>
        </div>
      ) : (
        field
      )}
      {hint && <small id={hintId}>{hint}</small>}
      {error && (
        <span className="field-error" id={errorId}>
          {error}
        </span>
      )}
    </div>
  );
}

import type { KeyboardEvent } from "react";

// A native modal makes the document inert, but some browsers still send Tab
// to the browser chrome at the boundary. Keep adjacent keyboard stops local.
export function wrapModalFocus(event: KeyboardEvent<HTMLDialogElement>) {
  if (
    event.key !== "Tab" ||
    event.defaultPrevented ||
    event.altKey ||
    event.metaKey ||
    event.ctrlKey
  )
    return;
  const dialog = event.currentTarget;
  const stops = Array.from(
    dialog.querySelectorAll<HTMLElement>(
      'button, a[href], input, select, textarea, [tabindex], [contenteditable="true"]',
    ),
  ).filter(
    (el) =>
      el.tabIndex >= 0 &&
      !el.matches(":disabled") &&
      !el.closest("[inert]") &&
      el.getClientRects().length &&
      getComputedStyle(el).visibility === "visible",
  );
  const first = stops.at(0);
  const last = stops.at(-1);
  if (!first || !last) return;
  if (dialog.ownerDocument.activeElement === (event.shiftKey ? first : last)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
}

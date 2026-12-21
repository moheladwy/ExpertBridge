"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Icon } from "@/design-system/identity";

/** True when the previous history entry is a page of this site (not a direct or external entry). */
export function canGoBackInApp() {
  const nav = (window as unknown as { navigation?: { canGoBack?: unknown } })
    .navigation;
  // The Navigation API lists only this origin's entries for the tab.
  if (nav && typeof nav.canGoBack === "boolean") return nav.canGoBack;
  return (
    history.length > 1 && document.referrer.startsWith(location.origin + "/")
  );
}

/**
 * History-aware Back: returns to the list, search or page the reader came from (keeping its
 * position), and falls back to a fixed destination on direct entry or without JavaScript.
 */
export function BackLink({
  fallback,
  label,
}: {
  fallback: string;
  label: string;
}) {
  const router = useRouter();
  return (
    <Link
      className="action"
      href={fallback}
      onClick={(event) => {
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey ||
          !canGoBackInApp()
        )
          return;
        event.preventDefault();
        router.back();
      }}
    >
      <Icon name="arrow-left" />
      {label}
    </Link>
  );
}

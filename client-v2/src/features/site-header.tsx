"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Icon } from "@/design-system/identity";
import { wrapModalFocus } from "@/design-system/modal-focus";
import { withReturn } from "@/contracts/return-to";
import { useAccess, useAttempt } from "./access";
import { BrandMark } from "./art";
import { UnreadBadge } from "./unread-badge";

const guestLinks = [
  { href: "/AboutUs", label: "About us" },
  { href: "/home", label: "Community" },
  { href: "/jobs", label: "Find work" },
];
const memberLinks = [
  { href: "/home", label: "Home" },
  { href: "/jobs", label: "Jobs" },
  { href: "/offers", label: "Offers" },
  { href: "/my-jobs", label: "My jobs" },
  { href: "/notifications", label: "Notifications" },
];
const authRoutes = ["/login", "/signup", "/verify-email"];

function isDark() {
  return document.documentElement.classList.contains("dark");
}
function subscribe(notify: () => void) {
  const observer = new MutationObserver(notify);
  observer.observe(document.documentElement, { attributeFilter: ["class"] });
  return () => {
    observer.disconnect();
  };
}
function ThemeToggle() {
  const dark = useSyncExternalStore(subscribe, isDark, () => false);
  useEffect(() => {
    // Without a saved choice the page follows the system theme, including changes after load.
    const query = matchMedia("(prefers-color-scheme: dark)");
    const follow = () => {
      let saved: string | null = null;
      try {
        saved = localStorage.getItem("span.theme");
      } catch {}
      if (saved !== "light" && saved !== "dark")
        document.documentElement.classList.toggle("dark", query.matches);
    };
    query.addEventListener("change", follow);
    return () => {
      query.removeEventListener("change", follow);
    };
  }, []);
  const label = dark ? "Light mode" : "Dark mode";
  return (
    <button
      type="button"
      className="ico"
      aria-label={label}
      title={label}
      onClick={() => {
        const next = dark ? "light" : "dark";
        try {
          localStorage.setItem("span.theme", next);
        } catch {}
        document.documentElement.classList.toggle("dark", next === "dark");
        window.dispatchEvent(new Event("span-theme"));
      }}
    >
      <Icon name={dark ? "sun" : "moon"} />
    </button>
  );
}

export function SiteHeader() {
  const path = usePathname();
  const access = useAccess();
  const { attempt, pending } = useAttempt();
  const menu = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => menu.current?.close(), [path]);
  const member = !["guest", "checking", "configuration"].includes(access.kind);
  const links = member ? memberLinks : guestLinks;
  const signIn = authRoutes.includes(path)
    ? "/login"
    : withReturn("/login", path);
  const current = (href: string) =>
    path === href || (href !== "/home" && path.startsWith(href + "/"));
  const items = links.map((link) => (
    <Link
      key={link.href}
      href={link.href}
      aria-current={current(link.href) ? "page" : undefined}
    >
      {link.label}
    </Link>
  ));
  const account = member ? (
    <button
      type="button"
      className="btn outline"
      disabled={pending}
      onClick={() => void attempt((a) => a.logout())}
    >
      Sign out
    </button>
  ) : (
    <Link
      className="btn"
      href={path === "/login" ? "/signup" : signIn}
      aria-busy={access.kind === "checking" || undefined}
    >
      {path === "/login" ? "Sign up" : "Sign in"}
    </Link>
  );
  return (
    <header className="bar">
      <div className="wrap nav">
        <Link
          href={member ? "/home" : "/"}
          className="brand"
          aria-label="ExpertBridge home"
        >
          <BrandMark />
          ExpertBridge
        </Link>
        <nav className="navlinks" aria-label="Main navigation">
          {items}
        </nav>
        <div className="end">
          <UnreadBadge />
          <ThemeToggle />
          <span className="wideOnly row">{account}</span>
          <button
            ref={opener}
            type="button"
            className="ico phone"
            aria-label="Menu"
            aria-haspopup="dialog"
            aria-expanded={open}
            onClick={() => {
              menu.current?.showModal();
              setOpen(true);
            }}
          >
            <Icon name="menu" />
          </button>
        </div>
      </div>
      <dialog
        ref={menu}
        className="eb-menu"
        aria-label="Menu"
        onKeyDown={wrapModalFocus}
        onClose={() => {
          setOpen(false);
          opener.current?.focus();
        }}
      >
        <nav aria-label="Main navigation">
          <button type="button" onClick={() => menu.current?.close()}>
            <Icon name="x" />
            Close menu
          </button>
          {items}
          {account}
        </nav>
      </dialog>
    </header>
  );
}

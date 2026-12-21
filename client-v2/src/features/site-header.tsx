"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Icon } from "@/design-system/identity";
import { wrapModalFocus } from "@/design-system/modal-focus";
import { withReturn } from "@/contracts/return-to";
import { recentOwner } from "@/browser/recent-searches";
import {
  isDarkTheme,
  migrateTheme,
  saveTheme,
  storedTheme,
  type ThemeChoice,
} from "@/browser/theme-choice";
import { useAccess, useAttempt } from "./access";
import { BrandMark } from "./art";
import { SearchLauncher } from "./search/search-dialog";
import "./site-parts.css";
import { UnreadBadge } from "./unread-badge";
import { useHere } from "./member-gate";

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
/** Pages that only a signed-in member can see. */
const privateRoute = (path: string) =>
  /^\/(?:profile|offers|notifications|onboarding|my-jobs(?:\/[^/]+)?|posts\/create|posts\/[^/]+\/edit|job-postings\/.+|job\/[^/]+\/applications)$/.test(
    path,
  );
const themeLabels: Record<ThemeChoice, string> = {
  system: "System",
  light: "Light",
  dark: "Dark",
};
const themeIcons = {
  system: "monitor-smartphone",
  light: "sun",
  dark: "moon",
} as const;

function storage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
const themeNow = () => storedTheme(storage());
function subscribeTheme(notify: () => void) {
  window.addEventListener("span-theme", notify);
  window.addEventListener("storage", notify);
  return () => {
    window.removeEventListener("span-theme", notify);
    window.removeEventListener("storage", notify);
  };
}
/** Light, Dark or System (follow the OS, including changes after load). */
function ThemeMenu() {
  const choice = useSyncExternalStore(subscribeTheme, themeNow, () => null);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    // A same-origin legacy choice applies once when there is no v2 choice.
    if (migrateTheme(storage())) window.dispatchEvent(new Event("span-theme"));
  }, []);
  useEffect(() => {
    if (!choice) return;
    const query = matchMedia("(prefers-color-scheme: dark)");
    const apply = () =>
      document.documentElement.classList.toggle(
        "dark",
        isDarkTheme(choice, query.matches),
      );
    apply();
    query.addEventListener("change", apply);
    return () => {
      query.removeEventListener("change", apply);
    };
  }, [choice]);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (
        !panel.current?.contains(e.target as Node) &&
        !button.current?.contains(e.target as Node)
      )
        setOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  const pick = (next: ThemeChoice) => {
    saveTheme(storage(), next);
    window.dispatchEvent(new Event("span-theme"));
    setOpen(false);
    button.current?.focus();
  };
  const shown = choice ?? "system";
  return (
    <span className="eb-theme">
      <button
        ref={button}
        type="button"
        className="ico"
        aria-label={`Theme: ${themeLabels[shown]}`}
        title={`Theme: ${themeLabels[shown]}`}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          setOpen(!open);
        }}
      >
        <Icon name={themeIcons[shown]} />
      </button>
      <div
        ref={panel}
        id={id}
        role="group"
        aria-label="Theme"
        className="eb-theme-panel"
        hidden={!open}
      >
        {(Object.keys(themeLabels) as ThemeChoice[]).map((t) => (
          <button
            key={t}
            type="button"
            className="menuitem tool"
            aria-pressed={t === shown}
            onClick={() => {
              pick(t);
            }}
          >
            <Icon name={themeIcons[t]} />
            {themeLabels[t]}
          </button>
        ))}
      </div>
    </span>
  );
}

export function SiteHeader() {
  const path = usePathname();
  const router = useRouter();
  const access = useAccess();
  const { attempt, pending, message, say } = useAttempt();
  const menu = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => menu.current?.close(), [path]);
  const member = !["guest", "checking", "configuration"].includes(access.kind);
  const ready = access.kind === "ready";
  const links = member ? memberLinks : guestLinks;
  // The full validated address (path, query and fragment) survives sign-in (J19).
  const here = useHere();
  const signIn = authRoutes.includes(path)
    ? "/login"
    : withReturn("/login", here);
  const current = (href: string) =>
    path === href || (href !== "/home" && path.startsWith(href + "/"));
  // Every activation closes the phone menu, including the current page and query-only links.
  const close = () => menu.current?.close();
  const items = (inMenu: boolean) =>
    links.map((link) => (
      <Link
        key={link.href}
        href={link.href}
        aria-current={current(link.href) ? "page" : undefined}
        onClick={inMenu ? close : undefined}
      >
        {link.label}
      </Link>
    ));
  const logout = async () => {
    say("");
    const ok = await attempt((a) => a.logout());
    if (!ok) return;
    close();
    // A member-only page is replaced by sign-in, so Back cannot return to it; public pages
    // simply re-render for the guest.
    if (privateRoute(path))
      router.replace(withReturn("/login", path + window.location.search));
  };
  const profile = (inMenu: boolean) =>
    ready ? (
      <Link
        className={inMenu ? undefined : "btn outline"}
        href="/profile"
        aria-current={path === "/profile" ? "page" : undefined}
        onClick={inMenu ? close : undefined}
      >
        <Icon name="users" />
        My profile
      </Link>
    ) : null;
  const account = (inMenu: boolean) =>
    member ? (
      <button
        type="button"
        className={inMenu ? undefined : "btn outline"}
        disabled={pending}
        aria-busy={pending || undefined}
        onClick={() => void logout()}
      >
        {pending ? "Signing out…" : "Sign out"}
      </button>
    ) : (
      <Link
        className={inMenu ? undefined : "btn"}
        href={path === "/login" ? "/signup" : signIn}
        aria-busy={access.kind === "checking" || undefined}
        onClick={inMenu ? close : undefined}
      >
        {path === "/login" ? "Sign up" : "Sign in"}
      </Link>
    );
  const problem = message ? (
    <p role="alert" className="alert eb-header-alert">
      Sign-out did not finish: {message} Try again.
    </p>
  ) : null;
  return (
    <header className="bar">
      <div className="wrap nav">
        <Link
          href={member ? "/home" : "/"}
          className="brand"
          aria-label="ExpertBridge home"
        >
          <BrandMark />
          <span className="brandText">ExpertBridge</span>
        </Link>
        <nav className="navlinks" aria-label="Main navigation">
          {items(false)}
        </nav>
        <div className="end">
          <UnreadBadge />
          <SearchLauncher owner={recentOwner(access)} member={ready} />
          <ThemeMenu />
          <span className="wideOnly row">
            {profile(false)}
            {account(false)}
          </span>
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
      {problem && <div className="wrap wideOnly">{problem}</div>}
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
          <button type="button" onClick={close}>
            <Icon name="x" />
            Close menu
          </button>
          {items(true)}
          {profile(true)}
          {account(true)}
          {problem}
        </nav>
      </dialog>
    </header>
  );
}

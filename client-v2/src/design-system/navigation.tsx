"use client";
import { wrapModalFocus } from "./modal-focus";

import * as React from "react";

export interface NavItem {
  href: string;
  label: React.ReactNode;
  disabled?: boolean;
  secondary?: boolean;
}

interface NavState {
  currentPath?: string;
  label?: string;
  disabled?: boolean;
  loading?: boolean;
}

export interface NavLinksProps extends NavState {
  items?: readonly NavItem[];
}

const fixtureLinks: readonly NavItem[] = [
  { href: "#home", label: "Home" },
  { href: "#projects", label: "Projects" },
  { href: "#menu", label: "Menu" },
];

function LoadingStatus({ loading }: { loading?: boolean }) {
  return (
    <span className="span-nav-status" role="status">
      {loading ? "Loading…" : null}
    </span>
  );
}

function NavItemList({
  items,
  currentPath,
  disabled,
  loading,
  sample,
}: Omit<NavState, "label"> & {
  items: readonly NavItem[];
  sample?: boolean;
}) {
  return (
    <ul
      className={sample ? "span-nav-strip" : "span-nav-list"}
      aria-busy={loading || undefined}
      role="list"
    >
      {items.map((item) => {
        const unavailable = disabled || loading || item.disabled;
        return (
          <li key={item.href}>
            <a
              className={`span-nav-control ${sample ? "span-nav-sample-control" : "span-nav-link"}`}
              href={unavailable ? undefined : item.href}
              role={unavailable ? "link" : undefined}
              aria-disabled={unavailable || undefined}
              aria-current={currentPath === item.href ? "page" : undefined}
            >
              {item.label}
            </a>
          </li>
        );
      })}
    </ul>
  );
}

export function NavLinks({
  items,
  currentPath,
  label = "Navigation",
  disabled,
  loading,
}: NavLinksProps) {
  return (
    <nav
      className="span-nav-sample"
      data-span="Navigation"
      data-loading={loading || undefined}
      aria-label={label}
    >
      <NavItemList
        sample
        items={items ?? fixtureLinks}
        currentPath={currentPath ?? (items ? undefined : fixtureLinks[0].href)}
        disabled={disabled}
        loading={loading}
      />
      <LoadingStatus loading={loading} />
    </nav>
  );
}

export interface TabItem {
  id: string;
  label: React.ReactNode;
  panel: React.ReactNode;
  disabled?: boolean;
}

export interface TabsProps {
  items: readonly TabItem[];
  label: string;
  defaultValue?: string;
  value?: string;
  onValueChange?: (id: string) => void;
  disabled?: boolean;
  loading?: boolean;
}

export function Tabs({
  items,
  label,
  defaultValue,
  value,
  onValueChange,
  disabled,
  loading,
}: TabsProps) {
  const instance = React.useId();
  const [uncontrolledValue, setValue] = React.useState(defaultValue);
  const [focusedId, setFocusedId] = React.useState<string>();
  const available = items.filter((item) => !item.disabled);
  const selected =
    available.find((item) => item.id === (value ?? uncontrolledValue))?.id ??
    available[0]?.id;
  const roving = available.some((item) => item.id === focusedId)
    ? focusedId
    : selected;
  const blocked = disabled || loading;
  const tabId = (id: string) => `${instance}-tab-${encodeURIComponent(id)}`;
  const panelId = (id: string) => `${instance}-panel-${encodeURIComponent(id)}`;

  function activate(id: string) {
    if (id === selected) return;
    if (value === undefined) setValue(id);
    onValueChange?.(id);
  }

  function moveFocus(
    event: React.KeyboardEvent<HTMLButtonElement>,
    id: string,
  ) {
    if (
      blocked ||
      !available.length ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    )
      return;
    const index = available.findIndex((item) => item.id === id);
    let target: TabItem;

    switch (event.key) {
      case "Home":
        target = available[0];
        break;
      case "End":
        target = available[available.length - 1];
        break;
      case "ArrowLeft":
      case "ArrowRight": {
        const rtl = event.currentTarget.matches(":dir(rtl)");
        const step = (event.key === "ArrowRight") === !rtl ? 1 : -1;
        target =
          available[(index + step + available.length) % available.length];
        break;
      }
      default:
        return;
    }

    event.preventDefault();
    event.currentTarget.ownerDocument.getElementById(tabId(target.id))?.focus();
  }

  return (
    <div className="span-nav-tabs" data-span="Tabs">
      <div className="span-nav-sample" data-loading={loading || undefined}>
        <div
          className="span-nav-strip"
          role="tablist"
          aria-label={label}
          aria-busy={loading || undefined}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget))
              setFocusedId(undefined);
          }}
        >
          {items.map((item) => {
            const unavailable = blocked || item.disabled;
            return (
              <button
                key={item.id}
                id={tabId(item.id)}
                className="span-nav-control span-nav-sample-control"
                type="button"
                role="tab"
                aria-controls={panelId(item.id)}
                aria-selected={selected === item.id}
                disabled={unavailable}
                tabIndex={!unavailable && roving === item.id ? 0 : -1}
                onFocus={() => {
                  setFocusedId(item.id);
                }}
                onKeyDown={(event) => {
                  moveFocus(event, item.id);
                }}
                onClick={() => {
                  activate(item.id);
                }}
              >
                {item.label}
              </button>
            );
          })}
        </div>
        <LoadingStatus loading={loading} />
      </div>
      {items.map((item) => (
        <div
          key={item.id}
          id={panelId(item.id)}
          className="span-nav-panel"
          role="tabpanel"
          aria-labelledby={tabId(item.id)}
          hidden={selected !== item.id}
          tabIndex={0}
        >
          {item.panel}
        </div>
      ))}
    </div>
  );
}

export interface NavigationProps extends NavState {
  items: readonly NavItem[];
  brand?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
}
export function Navigation({
  items,
  brand,
  actions,
  children,
  label = "Main navigation",
  ...state
}: NavigationProps) {
  const id = React.useId();
  const menu = React.useRef<HTMLDialogElement>(null);
  const opener = React.useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = React.useState(false);
  React.useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const desktop = window.matchMedia("(min-width:1024px)");
    const close = () => menu.current?.close();
    desktop.addEventListener("change", close);
    return () => {
      desktop.removeEventListener("change", close);
    };
  }, []);
  return (
    <div className="span-nav-shell" data-span="Navigation">
      <a className="span-nav-skip" href={"#" + id}>
        Skip to content
      </a>
      <header className="span-nav-header">
        {brand}
        <nav className="span-nav-full" aria-label={label}>
          <NavItemList items={items} {...state} />
        </nav>
        {actions}
        <button
          className="span-nav-control span-nav-toggle"
          type="button"
          ref={opener}
          disabled={state.disabled || state.loading}
          aria-controls={id + "-menu"}
          aria-expanded={expanded}
          aria-haspopup="dialog"
          onClick={() => {
            menu.current?.showModal();
            setExpanded(true);
          }}
        >
          Menu
        </button>
      </header>
      <dialog
        onKeyDown={wrapModalFocus}
        ref={menu}
        className="span-nav-drawer"
        id={id + "-menu"}
        aria-label="Menu"
        onClose={() => {
          setExpanded(false);
          opener.current?.focus();
        }}
      >
        <button
          className="span-nav-control"
          type="button"
          onClick={() => menu.current?.close()}
        >
          Close menu
        </button>
        <nav
          aria-label={label}
          onClick={(e) => {
            if ((e.target as Element).closest("a[href]")) menu.current?.close();
          }}
        >
          <NavItemList {...state} items={items} />
        </nav>
      </dialog>
      <div className="span-nav-body">
        <nav className="span-nav-rail" aria-label={label}>
          <NavItemList
            items={items.filter((item) => !item.secondary)}
            {...state}
          />
        </nav>
        <main tabIndex={-1} id={id} className="span-nav-main">
          {children}
        </main>
      </div>
    </div>
  );
}

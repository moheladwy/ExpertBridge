"use client";
import { useEffect, useSyncExternalStore } from "react";
const modes = ["system", "light", "dark"] as const;
type Mode = (typeof modes)[number];
let override: Mode | undefined;
function current(): Mode {
  if (override) return override;
  try {
    const mode = localStorage.getItem("span.theme");
    if (mode === "dark" || mode === "light") return mode;
  } catch {}
  return "system";
}
function subscribe(notify: () => void) {
  const sync = () => {
    override = undefined;
    notify();
  };
  window.addEventListener("storage", sync);
  window.addEventListener("span-theme", notify);
  return () => {
    window.removeEventListener("storage", sync);
    window.removeEventListener("span-theme", notify);
  };
}
export function ThemeChoice() {
  const mode = useSyncExternalStore(subscribe, current, () => "system");
  useEffect(() => {
    const query = matchMedia("(prefers-color-scheme: dark)");
    const apply = () =>
      document.documentElement.classList.toggle(
        "dark",
        mode === "dark" || (mode === "system" && query.matches),
      );
    apply();
    query.addEventListener("change", apply);
    return () => {
      query.removeEventListener("change", apply);
    };
  }, [mode]);
  return (
    <label className="span-theme">
      Theme
      <select
        value={mode}
        onChange={(event) => {
          const value = event.target.value as Mode;
          try {
            localStorage.setItem("span.theme", value);
            override = undefined;
          } catch {
            override = value;
          }
          window.dispatchEvent(new Event("span-theme"));
        }}
      >
        {modes.map((m) => (
          <option key={m} value={m}>
            {m[0].toUpperCase() + m.slice(1)}
          </option>
        ))}
      </select>
    </label>
  );
}

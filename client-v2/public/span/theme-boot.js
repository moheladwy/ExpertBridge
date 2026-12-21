(() => {
  let mode = "system";
  try {
    mode = localStorage.getItem("span.theme") || mode;
  } catch {
    // Storage may be unavailable; fall back to the system preference.
  }
  document.documentElement.classList.toggle(
    "dark",
    mode === "dark" ||
      (mode !== "light" && matchMedia("(prefers-color-scheme: dark)").matches),
  );
})();

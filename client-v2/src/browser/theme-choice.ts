export type ThemeChoice = "system" | "light" | "dark";
export type ThemeStore = Pick<Storage, "getItem" | "setItem">;

/** The key public/span/theme-boot.js reads before first paint. */
export const themeKey = "span.theme";
/** The legacy client's key on the same origin. */
export const legacyThemeKey = "vite-ui-theme";
const choices: readonly ThemeChoice[] = ["system", "light", "dark"];
const isChoice = (v: unknown): v is ThemeChoice =>
  choices.includes(v as ThemeChoice);

// Holds a choice for this page when storage refuses the write.
let unsaved: ThemeChoice | undefined;
/** The saved v2 choice; anything missing or unknown means "follow the system". */
export function storedTheme(store: ThemeStore | null): ThemeChoice {
  if (unsaved) return unsaved;
  try {
    const saved = store?.getItem(themeKey);
    if (isChoice(saved)) return saved;
  } catch {}
  return "system";
}
/**
 * Honor a valid legacy choice once, and only when no v2 choice exists, by copying it to the
 * v2 key. Returns true when it copied a value.
 */
export function migrateTheme(store: ThemeStore | null) {
  try {
    if (isChoice(store?.getItem(themeKey))) return false;
    const legacy = store?.getItem(legacyThemeKey);
    if (!isChoice(legacy)) return false;
    store?.setItem(themeKey, legacy);
    return true;
  } catch {
    return false;
  }
}
/** Persist an explicit choice; System is stored too so a legacy value is not re-imported. */
export function saveTheme(store: ThemeStore | null, choice: ThemeChoice) {
  try {
    if (!store) throw Error("No storage");
    store.setItem(themeKey, choice);
    unsaved = undefined;
    return true;
  } catch {
    unsaved = choice;
    return false;
  }
}
export function isDarkTheme(choice: ThemeChoice, systemDark: boolean) {
  return choice === "dark" || (choice === "system" && systemDark);
}

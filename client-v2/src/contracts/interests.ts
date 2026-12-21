import { interestName, maxInterests, minInterests } from "./account-form";

/** One onboarding topic: the canonical English name the API stores and its Arabic alias. */
export type Interest = { name: string; arabic: string };

/** Fold case, Arabic diacritics/tatweel and common letter variants so either spelling matches. */
export function foldInterest(value: string) {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[\u0622\u0623\u0625\u0671]/g, "\u0627")
    .replace(/\u0649/g, "\u064A")
    .replace(/\u0629/g, "\u0647")
    .replace(/\s+/g, " ")
    .trim();
}

/** GET /api/tags rows → unique canonical topics, keeping the first Arabic alias seen. */
export function projectInterests(rows: unknown): Interest[] {
  if (!Array.isArray(rows)) throw Error("Invalid interests");
  const out: Interest[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const name = interestName(
      typeof r.englishName === "string" ? r.englishName : "",
    );
    if (!name) continue;
    const arabic =
      typeof r.arabicName === "string"
        ? r.arabicName.trim().replace(/\s+/g, " ").slice(0, 64)
        : "";
    const known = out.find((x) => x.name === name);
    if (!known) out.push({ name, arabic });
    else if (!known.arabic && arabic) known.arabic = arabic;
  }
  return out;
}

/** Topics whose English or Arabic name contains the typed text, across the whole catalog. */
export function matchInterests(catalog: readonly Interest[], typed: string) {
  const q = foldInterest(typed);
  if (!q) return [...catalog];
  return catalog.filter(
    (t) =>
      foldInterest(t.name).includes(q) ||
      (!!t.arabic && foldInterest(t.arabic).includes(q)),
  );
}

/**
 * The name to submit for typed text: an exact English or Arabic alias maps to the canonical
 * English name; anything else becomes a normalized custom topic (or undefined if invalid).
 */
export function canonicalInterest(
  catalog: readonly Interest[],
  typed: string,
): string | undefined {
  const q = foldInterest(typed);
  if (!q) return undefined;
  const hit = catalog.find(
    (t) =>
      foldInterest(t.name) === q ||
      (!!t.arabic && foldInterest(t.arabic) === q),
  );
  return hit ? hit.name : interestName(typed);
}

/** Unique canonical names in selection order, validated against the API's 5–20 rule. */
export function interestSelection(
  catalog: readonly Interest[],
  chosen: readonly string[],
):
  | { ok: true; tags: string[] }
  | { ok: false; reason: "few" | "many"; tags: string[] } {
  const tags: string[] = [];
  for (const c of chosen) {
    const name = canonicalInterest(catalog, c);
    if (name && !tags.includes(name)) tags.push(name);
  }
  if (tags.length < minInterests) return { ok: false, reason: "few", tags };
  if (tags.length > maxInterests) return { ok: false, reason: "many", tags };
  return { ok: true, tags };
}

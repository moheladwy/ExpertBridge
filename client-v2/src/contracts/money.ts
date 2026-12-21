/**
 * The one money grammar for every amount a member types (job budget, bid, offer).
 *
 * Accepted: optional leading "$", then plain ASCII digits ("1250") or standard
 * thousands groups ("1,250"), then optionally "." and one or two cent digits.
 * Anything else is rejected rather than guessed: "12,50" (decimal comma), "10 20"
 * (inner space), "1.250,00", "1e3", signs, non-ASCII digits and over-precise cents.
 * The accepted grammar has a single reading, so the amount shown to the member and
 * the amount serialized for the API are always the same number.
 */
export type MoneyResult =
  { ok: true; value: number; display: string } | { ok: false; error: string };

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
/** Exact two-decimal USD display used for every confirmation of a typed amount. */
export const formatAmount = (n: number) => usd.format(n);

const isDigit = (c: string) => c >= "0" && c <= "9";
const allDigits = (s: string) => s.length > 0 && Array.from(s).every(isDigit);

/** Whole-dollar digits from "1250" or "1,250,000"; null when grouping is not standard. */
function wholeDigits(s: string): string | null {
  if (!s.includes(",")) return allDigits(s) ? s : null;
  const groups = s.split(",");
  const [head, ...rest] = groups;
  if (head.length < 1 || head.length > 3 || !allDigits(head)) return null;
  if (!rest.every((g) => g.length === 3 && allDigits(g))) return null;
  return groups.join("");
}

const malformed = "Enter digits only, like 1250 or 1,250.50.";

/** Strictly read a typed USD amount; returns the exact value or a member-facing reason. */
export function readMoney(
  input: string,
  { min, max }: { min: number; max: number },
): MoneyResult {
  let s = input.trim();
  if (!s) return { ok: false, error: "Enter an amount." };
  if (s.startsWith("$")) s = s.slice(1).trimStart();
  if (/\s/u.test(s))
    return { ok: false, error: "Remove the spaces inside the amount." };
  const dot = s.indexOf(".");
  const whole = dot < 0 ? s : s.slice(0, dot);
  const cents = dot < 0 ? "" : s.slice(dot + 1);
  // "12,50" or "1.250,00": a comma used as the decimal mark is ambiguous here.
  if (/,\d{1,2}$/.test(s) || (dot >= 0 && s.indexOf(",", dot) > dot))
    return { ok: false, error: "Use a dot for cents, like 12.50." };
  if (dot >= 0 && (cents.length < 1 || cents.length > 2 || !allDigits(cents)))
    return {
      ok: false,
      error:
        cents.length > 2 && allDigits(cents)
          ? "Use at most two digits for cents."
          : malformed,
    };
  const digits = wholeDigits(whole);
  if (digits === null) return { ok: false, error: malformed };
  const range = `Enter an amount from ${formatAmount(min)} to ${formatAmount(max)}.`;
  const significant = digits.replace(/^0+(?=\d)/, "");
  if (significant.length > 15) return { ok: false, error: range };
  const totalCents = Number(significant) * 100 + Number(cents.padEnd(2, "0"));
  const value = totalCents / 100;
  if (value < min || value > max) return { ok: false, error: range };
  return { ok: true, value, display: formatAmount(value) };
}

/** Field hint: the exact amount that will be sent, or the accepted range while it is not valid. */
export function amountHint(
  input: string,
  bounds: { min: number; max: number },
  label: string,
) {
  const r = readMoney(input, bounds);
  return r.ok
    ? `${label}: ${r.display}`
    : `${formatAmount(bounds.min)} to ${formatAmount(bounds.max)}`;
}

/** Bounds each flow applies, matching the API validators (job budgets keep the $1 floor). */
export const moneyBounds = {
  budget: { min: 1, max: 1_000_000 },
  bid: { min: 0, max: 1_000_000 },
  offer: { min: 0, max: 1_000_000 },
} as const;

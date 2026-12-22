/** Full local date and time, for assistive technology and the hover title. */
export function exactTime(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en", {
    dateStyle: "long",
    timeStyle: "short",
  }).format(date);
}

/**
 * A relative time ("3h ago") whose exact date and time is part of the accessible name
 * and machine-readable through `dateTime`.
 */
export function ExactTime({
  iso,
  label,
}: {
  iso: string;
  label: (iso: string) => string;
}) {
  const exact = exactTime(iso);
  return (
    <time dateTime={iso} title={exact || undefined}>
      {label(iso)}
      {exact && <span className="eb-visually-hidden"> ({exact})</span>}
    </time>
  );
}

// An unsigned ASCII decimal with a nonempty whole part and up to two fractional digits.
export function isAsciiDecimal(value: string, maxWhole = Infinity): boolean {
  const dot = value.indexOf(".");
  const whole = dot < 0 ? value.length : dot;
  if (whole === 0 || whole > maxWhole) return false;
  if (dot >= 0 && (value.length < dot + 2 || value.length > dot + 3))
    return false;
  for (let i = 0; i < value.length; i++) {
    if (i === dot) continue;
    const code = value.charCodeAt(i);
    if (code < 48 || code > 57) return false;
  }
  return true;
}

/** Accept configuration, never a request Host, route segment or returnTo value. */
export function trustedOrigin(input: string | undefined) {
  if (!input) throw new Error("Origin is required");
  const url = new URL(input);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    (url.protocol !== "https:" && !(loopback && url.protocol === "http:")) ||
    (input !== url.origin && input !== url.origin + "/")
  )
    throw new Error("Expected an HTTPS origin or loopback");
  return url.origin;
}

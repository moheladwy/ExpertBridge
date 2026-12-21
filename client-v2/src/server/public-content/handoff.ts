import "server-only";
import { randomUUID } from "node:crypto";
import { headers } from "next/headers";

/**
 * The proxy (src/proxy.ts) reads a public document's visibility first so it can answer 429/503
 * itself (#413 J23). When it lets the request through, it hands its outcome to the render through
 * this process-wide store and a request header naming the entry, so the render does not read the
 * same resources again. The header is always replaced by the proxy, entries are keyed by resource
 * and expire within seconds, and a render without a usable entry (another process, a prefetch)
 * simply reads for itself.
 */
export const handoffHeader = "x-eb-document-read";
type Kind = "post" | "job" | "profile";
type Entry = { key: string; value: unknown; at: number };
const ttl = 10_000;
// One store per process: the proxy and the page renders are bundled separately.
const scope = globalThis as typeof globalThis & {
  [key: symbol]: Map<string, Entry> | undefined;
};
const store = (scope[Symbol.for("expertbridge.document-handoff")] ??= new Map<
  string,
  Entry
>());

export function handOff(
  kind: Kind,
  id: string,
  value: unknown,
  now = Date.now(),
) {
  for (const [token, entry] of store)
    if (now - entry.at > ttl) store.delete(token);
  const token = randomUUID();
  store.set(token, { key: kind + ":" + id, value, at: now });
  return token;
}

/** The proxy's outcome for this request's document, or a fresh read. */
export async function handedOff<T>(
  kind: Kind,
  id: string,
  read: (id: string) => Promise<T>,
): Promise<T> {
  const token = (await headers()).get(handoffHeader);
  const entry = token ? store.get(token) : undefined;
  if (entry && entry.key === kind + ":" + id && Date.now() - entry.at <= ttl)
    return entry.value as T;
  return read(id);
}

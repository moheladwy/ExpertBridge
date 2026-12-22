import type { Session } from "./session";
import { trustedOrigin } from "../contracts/origin";
import {
  interestSelection,
  projectInterests,
  type Interest,
} from "../contracts/interests";

type Send = (req: Request) => Promise<Response>;

async function call(
  session: Session,
  apiOrigin: string,
  path: string,
  send: Send,
  body?: unknown,
) {
  const bearer = await session.token();
  session.assertCurrent();
  const response = await send(
    new Request(trustedOrigin(apiOrigin) + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: `Bearer ${bearer}`,
        Accept: "application/json",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.any([session.signal, AbortSignal.timeout(10000)]),
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  session.assertCurrent();
  return response;
}

/**
 * The whole topic catalog with Arabic aliases. Submissions use the canonical lowercase
 * English name (the onboarding contract); the alias is for matching and display only.
 */
export async function loadInterests(
  session: Session,
  apiOrigin: string,
  send: Send = fetch,
): Promise<Interest[]> {
  const response = await call(session, apiOrigin, "/api/tags", send);
  if (!response.ok) throw Error("Interests unavailable");
  const rows: unknown = await response.json();
  session.assertCurrent();
  return projectInterests(rows);
}

export async function saveInterests(
  session: Session,
  apiOrigin: string,
  interests: readonly string[],
  send: Send = fetch,
  catalog: readonly Interest[] = [],
): Promise<"ok" | "invalid" | "reauth" | "unavailable"> {
  const selection = interestSelection(catalog, interests);
  if (!selection.ok) return "invalid";
  const { tags } = selection;
  try {
    const response = await call(
      session,
      apiOrigin,
      "/api/profiles/onboard",
      send,
      { tags },
    );
    if (response.ok) return "ok";
    if (response.status === 401) return "reauth";
    if (response.status === 400) return "invalid";
    return "unavailable";
  } catch (error) {
    session.assertCurrent();
    void error;
    return "unavailable";
  }
}

import type { Session } from "./session";
import { trustedOrigin } from "../contracts/origin";
import {
  interestName,
  maxInterests,
  minInterests,
} from "../contracts/account-form";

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

/** Suggested interests, as lowercase English names (the onboarding contract). */
export async function loadInterests(
  session: Session,
  apiOrigin: string,
  send: Send = fetch,
): Promise<string[]> {
  const response = await call(session, apiOrigin, "/api/tags", send);
  if (!response.ok) throw Error("Interests unavailable");
  const rows: unknown = await response.json();
  session.assertCurrent();
  if (!Array.isArray(rows)) throw Error("Invalid interests");
  const names = new Set<string>();
  for (const row of rows) {
    const name =
      row && typeof row === "object" && "englishName" in row
        ? interestName(
            String((row as { englishName: unknown }).englishName ?? ""),
          )
        : undefined;
    if (name) names.add(name);
  }
  return [...names];
}

export async function saveInterests(
  session: Session,
  apiOrigin: string,
  interests: readonly string[],
  send: Send = fetch,
): Promise<"ok" | "invalid" | "reauth" | "unavailable"> {
  const tags = [
    ...new Set(interests.map(interestName).filter((x): x is string => !!x)),
  ];
  if (tags.length < minInterests || tags.length > maxInterests)
    return "invalid";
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

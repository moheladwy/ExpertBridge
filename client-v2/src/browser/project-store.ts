import { configureStore } from "@reduxjs/toolkit";
import { createApi, fakeBaseQuery } from "@reduxjs/toolkit/query";
import { trustedOrigin } from "../contracts/origin";
import { entityId } from "../contracts/entity";
import { projectSummary, type ProjectSummary } from "../contracts/job";
import type { Session } from "./session";

/** The authoritative JobResponse facts (payment, description, dates, counterpart) plus its chat. */
export type Project = ProjectSummary & { kind: "ready"; chatId: string };
export type Outcome =
  Project | { kind: "missing" | "denied" | "reauth" | "offline" };
export type Transport = (req: Request) => Promise<Response>;

export function projectStore(
  session: Session,
  origin: string,
  profileId: string,
  send: Transport = fetch,
) {
  session.assertCurrent();
  const apiOrigin = trustedOrigin(origin);
  const api = createApi({
    baseQuery: fakeBaseQuery(),
    endpoints: (build) => ({
      project: build.query<Outcome, { scope: string; id: string }>({
        keepUnusedDataFor: 30,
        async queryFn({ scope, id }, { signal }) {
          if (scope !== session.key || !profileId || !session.emailVerified)
            return { data: { kind: "denied" } };
          if (!entityId(id)) return { data: { kind: "missing" } };
          try {
            const token = await session.token();
            session.assertCurrent();
            const response = await send(
              new Request(apiOrigin + "/api/jobs/" + id, {
                headers: { Authorization: "Bearer " + token },
                cache: "no-store",
                credentials: "omit",
                redirect: "error",
                referrerPolicy: "no-referrer",
                signal: AbortSignal.any([
                  signal,
                  session.signal,
                  AbortSignal.timeout(10000),
                ]),
              }),
            );
            session.assertCurrent();
            if (!response.ok)
              return {
                data: {
                  kind:
                    response.status === 404
                      ? "missing"
                      : response.status === 403
                        ? "denied"
                        : response.status === 401
                          ? "reauth"
                          : "offline",
                },
              };
            const job: unknown = await response.json();
            session.assertCurrent();
            if (!job || typeof job !== "object" || !("chatId" in job))
              return { data: { kind: "offline" } };
            if (
              !("authorId" in job && job.authorId === profileId) &&
              !("workerId" in job && job.workerId === profileId)
            )
              return { data: { kind: "denied" } };
            const chatId = job.chatId;
            let summary: ProjectSummary;
            try {
              summary = projectSummary(job, profileId);
            } catch {
              return { data: { kind: "offline" } };
            }
            if (summary.id !== id || !entityId(chatId))
              return { data: { kind: "offline" } };
            return { data: { kind: "ready", ...summary, chatId } };
          } catch {
            return { data: { kind: "offline" } };
          }
        },
      }),
    }),
  });
  const store = configureStore({
    reducer: { [api.reducerPath]: api.reducer },
    middleware: (get) => get().concat(api.middleware),
    devTools: false,
  });
  session.signal.addEventListener(
    "abort",
    () => {
      store.dispatch(api.util.resetApiState());
    },
    { once: true },
  );
  async function load(id: string): Promise<Outcome> {
    session.assertCurrent();
    const query = store.dispatch(
      api.endpoints.project.initiate(
        { scope: session.key, id },
        { subscribe: false, forceRefetch: true },
      ),
    );
    const result = await query;
    session.assertCurrent();
    return result.data ?? { kind: "offline" };
  }
  return { store, load };
}

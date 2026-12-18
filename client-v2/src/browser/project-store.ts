import { configureStore } from "@reduxjs/toolkit";
import { createApi, fakeBaseQuery } from "@reduxjs/toolkit/query";
import { trustedOrigin } from "../contracts/origin";
import { entityId } from "../contracts/entity";
import type { Session } from "./session";

export type Project = {
  kind: "ready";
  id: string;
  chatId: string;
  role: "Hirer" | "Worker";
  title: string;
  status: string;
  area: string;
  actualCost: number;
};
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
            const job = await response.json();
            session.assertCurrent();
            if (
              job?.id !== id ||
              !entityId(job.chatId) ||
              typeof job.title !== "string" ||
              typeof job.status !== "string" ||
              typeof job.area !== "string" ||
              !Number.isFinite(job.actualCost)
            )
              return { data: { kind: "offline" } };
            const role =
              job.authorId === profileId
                ? "Hirer"
                : job.workerId === profileId
                  ? "Worker"
                  : null;
            if (!role) return { data: { kind: "denied" } };
            return {
              data: {
                kind: "ready",
                id,
                chatId: job.chatId,
                title: job.title,
                status: job.status,
                area: job.area,
                actualCost: job.actualCost,
                role,
              },
            };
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

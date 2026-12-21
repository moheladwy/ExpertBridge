"use client";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  createEntityStore,
  entityStore,
  type EntityKind,
  type EntityStore,
  type StoreState,
} from "@/browser/entity-store";
import { trustedOrigin } from "@/contracts/origin";
import type { FeedPost } from "@/contracts/post";
import type { JobPosting } from "@/contracts/job";
import type { Session } from "@/browser/session";
import { useAccess } from "./access";

const empty = createEntityStore().getState();
const none = () => () => {};
const blank = () => empty;

/** The viewer-scoped cache for this tree, or null while access is still being checked. */
export function useEntityStore(): EntityStore | null {
  const access = useAccess();
  if (access.kind === "checking") return null;
  return entityStore(access.kind === "ready" ? access.session : null);
}
export function useStoreState(store: EntityStore | null): StoreState {
  return useSyncExternalStore(
    store?.subscribe ?? none,
    store?.getState ?? blank,
    blank,
  );
}
/** The member's session and API origin, or the anonymous origin for guests. */
export function useViewer() {
  const access = useAccess();
  const member = access.kind === "ready" ? access : null;
  return {
    member,
    session: (member?.session ?? null) as Session | null,
    api: member?.origin ?? trustedOrigin(process.env.NEXT_PUBLIC_API_URL),
  };
}

async function readEntity(
  kind: EntityKind,
  session: Session | null,
  api: string,
  id: string,
) {
  const { recoverRead } = await import("@/browser/failures");
  if (kind === "post") {
    const { readPost } = await import("@/browser/posts");
    return recoverRead(session, () => readPost(session, api, id));
  }
  const { readJob } = await import("@/browser/jobs");
  return recoverRead(session, () => readJob(session, api, id));
}

/**
 * One shared, retryable viewer snapshot per resource: every component on a detail page that
 * needs the member's view of a post or job reads it through here, so it is fetched once.
 */
export function useEntity<K extends EntityKind>(kind: K, id: string) {
  const store = useEntityStore();
  // Subscribing re-renders this component whenever the store changes.
  useStoreState(store);
  const { session, api } = useViewer();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!store) return;
    void store.read(
      kind,
      id,
      () =>
        readEntity(kind, session, api, id) as Promise<
          K extends "post" ? FeedPost : JobPosting
        >,
    );
  }, [store, kind, id, session, api, attempt]);
  return {
    store,
    value: store?.get(kind, id) ?? null,
    snapshot: store?.snapshot(kind, id) ?? { status: "loading" as const },
    retry: () => {
      setAttempt((n) => n + 1);
    },
  };
}

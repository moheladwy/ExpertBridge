"use client";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  createEntityStore,
  type EntityKind,
  type EntityOf,
  type EntityStore,
  type StoreState,
} from "@/browser/entity-store";
import { trustedOrigin } from "@/contracts/origin";
import type { Session } from "@/browser/session";
import { useAccess } from "./access";

const StoreContext = createContext<EntityStore | null>(null);
type Slot = { owner: Session | null; store: EntityStore };

/**
 * Owns this tree's viewer cache. Each session generation (a new account, or a fresh login with
 * the same UID) and the guest view get their own store; the previous one is disposed, and a
 * store bound to an ended generation ignores late writes. Two trees never share a store.
 * While access is being checked no store is offered, so nothing private renders meanwhile.
 */
export function EntityScope({ children }: { children: ReactNode }) {
  const access = useAccess();
  const owner =
    access.kind === "checking"
      ? undefined
      : access.kind === "ready"
        ? access.session
        : null;
  const [slot, setSlot] = useState<Slot | null>(null);
  let current = slot;
  if (owner !== undefined && slot?.owner !== owner) {
    current = {
      owner,
      store: createEntityStore({ signal: owner?.signal }),
    };
    setSlot(current);
  }
  // The replaced store is disposed once its successor is committed. (A member store also ends
  // with its session; disposing in an effect cleanup would break Strict Mode's remount check.)
  const previous = useRef<EntityStore | null>(null);
  useEffect(() => {
    const store = slot?.store ?? null;
    if (previous.current !== store) previous.current?.dispose();
    previous.current = store;
  }, [slot]);
  return (
    <StoreContext.Provider
      value={owner === undefined ? null : (current?.store ?? null)}
    >
      {children}
    </StoreContext.Provider>
  );
}

const empty = createEntityStore().getState();
const none = () => () => {};
const blank = () => empty;

/** The viewer-scoped cache for this tree, or null while access is still being checked. */
export function useEntityStore(): EntityStore | null {
  return useContext(StoreContext);
}
export function useStoreState(store: EntityStore | null): StoreState {
  return useSyncExternalStore(
    store?.subscribe ?? none,
    store?.getState ?? blank,
    blank,
  );
}
/** The shown value of each ID still in the store, in order. */
export function present<K extends EntityKind>(
  state: StoreState,
  kind: K,
  ids: readonly string[],
): EntityOf<K>[] {
  const map = state[kind] as unknown as Record<string, { value: EntityOf<K> }>;
  return ids.flatMap((id) => (map[id] ? [map[id].value] : []));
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
      () => readEntity(kind, session, api, id) as Promise<EntityOf<K>>,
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

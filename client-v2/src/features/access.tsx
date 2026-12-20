"use client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Access } from "@/browser/coordinator";
import type { watchAccess } from "@/browser/firebase";

export type Actions = ReturnType<typeof watchAccess>;
export type AccessState = Access | { kind: "configuration" };
type Value = { access: AccessState; actions: () => Actions | null };
const Context = createContext<Value | null>(null);

/** The single owner of Firebase in the page. It loads only after hydration. */
export function AccessProvider({ children }: { children: ReactNode }) {
  const [access, set] = useState<AccessState>({ kind: "checking" });
  const actions = useRef<Actions | null>(null);
  useEffect(() => {
    let active = true;
    import("@/browser/firebase")
      .then(({ watchAccess }) => {
        if (active)
          actions.current = watchAccess((state) => {
            if (active) set(state);
          });
      })
      .catch(() => {
        if (active) set({ kind: "configuration" });
      });
    return () => {
      active = false;
      actions.current?.dispose();
      actions.current = null;
    };
  }, []);
  const get = useCallback(() => actions.current, []);
  return (
    <Context.Provider value={{ access, actions: get }}>
      {children}
    </Context.Provider>
  );
}

export function useAccess() {
  const value = useContext(Context);
  if (!value) throw Error("AccessProvider is missing");
  return value.access;
}

/** Run one auth action at a time and translate failures into safe copy. */
export function useAttempt() {
  const value = useContext(Context);
  if (!value) throw Error("AccessProvider is missing");
  const { actions } = value;
  const [pending, busy] = useState(false);
  const [message, say] = useState("");
  const [tone, setTone] = useState<"info" | "error">("info");
  const running = useRef(false);
  const attempt = useCallback(
    async (work: (a: Actions) => Promise<unknown>, success = "") => {
      const current = actions();
      if (!current || running.current) return false;
      running.current = true;
      busy(true);
      say("");
      try {
        await work(current);
        setTone("info");
        say(success);
        return true;
      } catch (error) {
        const { describeAuthError } = await import("@/browser/auth-errors");
        setTone("error");
        say(describeAuthError(error));
        return false;
      } finally {
        running.current = false;
        busy(false);
      }
    },
    [actions],
  );
  return { pending, message, tone, attempt, say };
}

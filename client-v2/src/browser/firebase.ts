import "client-only";
import { initializeApp } from "@firebase/app";
import {
  getAuth,
  onIdTokenChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  GoogleAuthProvider,
  signOut,
  sendEmailVerification,
  sendPasswordResetEmail,
  createUserWithEmailAndPassword,
  updateProfile,
} from "@firebase/auth";
import { trustedOrigin } from "../contracts/origin";
import { coordinator, type Access } from "./coordinator";
import { register } from "./bootstrap";
import { AccountError } from "./auth-errors";

export type SignupForm = {
  firstName: string;
  lastName: string;
  email: string;
  password: string;
};
// Email action links return to this site; the host must be a Firebase authorized domain.
const actionLink = (path: string) => ({ url: location.origin + path });

// Called after mount only. A named app keeps the SDK persistence separate from v1.
export function watchAccess(publish: (state: Access) => void) {
  const config = {
    apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
    authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
    projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
    appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
  };
  if (
    Object.values(config).some((x) => !x?.trim()) ||
    !config.authDomain ||
    !/^[-a-z0-9.]+$/i.test(config.authDomain)
  )
    throw Error("Missing configuration");
  const api = trustedOrigin(process.env.NEXT_PUBLIC_API_URL);
  const runtime = coordinator(api, publish);
  const auth = getAuth(initializeApp(config, "expertbridge-v2"));
  let closed = false,
    revision = 0;
  function pause() {
    revision++;
    runtime.suspend();
  }
  async function restore() {
    pause();
    const pass = revision;
    await auth.authStateReady();
    if (!closed && pass === revision && !document.hidden)
      await runtime.resume(auth.currentUser);
  }
  function visible() {
    if (document.hidden) pause();
    else void restore();
  }
  function pageshow(event: PageTransitionEvent) {
    if (event.persisted) void restore();
  }
  function storage(event: StorageEvent) {
    if (!event.key || event.key.startsWith("firebase:")) void restore();
  }
  const off = onIdTokenChanged(auth, (user) => {
    if (!closed && user === auth.currentUser) void runtime.observe(user);
  });
  window.addEventListener("pagehide", pause);
  window.addEventListener("pageshow", pageshow);
  document.addEventListener("visibilitychange", visible);
  window.addEventListener("storage", storage);
  if (document.hidden) pause();
  return {
    email: (email: string, password: string) =>
      signInWithEmailAndPassword(auth, email, password),
    google: () => signInWithPopup(auth, new GoogleAuthProvider()),
    verify: async () => {
      if (auth.currentUser)
        await sendEmailVerification(
          auth.currentUser,
          actionLink("/verify-email"),
        );
    },
    reset: (email: string) =>
      sendPasswordResetEmail(auth, email, actionLink("/login")),
    signup: async (form: SignupForm) => {
      const { user } = await createUserWithEmailAndPassword(
        auth,
        form.email.trim(),
        form.password,
      );
      // Kept on the identity so a later profile reconciliation can still use the names.
      await updateProfile(user, {
        displayName: `${form.firstName.trim()} ${form.lastName.trim()}`,
      }).catch(() => undefined);
      const bound = await register(user, api, form);
      await sendEmailVerification(user, actionLink("/verify-email")).catch(
        () => undefined,
      );
      if (bound !== "ok")
        throw new AccountError(
          bound === "conflict" ? "account/conflict" : "account/unavailable",
        );
    },
    refresh: async () => {
      const user = auth.currentUser;
      pause();
      try {
        if (user) {
          await user.reload();
          if (!closed && auth.currentUser === user) await user.getIdToken(true);
        }
      } finally {
        if (!closed) await restore();
      }
    },
    logout: async () => {
      pause();
      try {
        await signOut(auth);
      } finally {
        if (!closed) await restore();
      }
    },
    dispose() {
      closed = true;
      revision++;
      off();
      runtime.dispose();
      window.removeEventListener("pagehide", pause);
      window.removeEventListener("pageshow", pageshow);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("storage", storage);
    },
  };
}

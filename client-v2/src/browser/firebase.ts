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
import { coordinator, watchLifecycle, type Access } from "./coordinator";
import { enroll } from "./bootstrap";
import { AccountError } from "./auth-errors";

export type SignupForm = {
  firstName: string;
  lastName: string;
  email: string;
  password: string;
};
// Email action links return to this site; the host must be a Firebase authorized domain.
const actionLink = (path: string) => ({ url: location.origin + path });

/** Build-time settings are absent or invalid; retrying in this tab cannot help. */
export class MissingConfiguration extends Error {
  override name = "MissingConfiguration";
  constructor() {
    super("Missing configuration");
  }
}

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
    throw new MissingConfiguration();
  let api: string;
  try {
    api = trustedOrigin(process.env.NEXT_PUBLIC_API_URL);
  } catch {
    throw new MissingConfiguration();
  }
  const runtime = coordinator(api, publish);
  const auth = getAuth(initializeApp(config, "expertbridge-v2"));
  let closed = false;
  const lifecycle = watchLifecycle(runtime, auth, { window, document });
  const off = onIdTokenChanged(auth, (user) => {
    if (!closed && user === auth.currentUser) void runtime.observe(user);
  });
  return {
    email: (email: string, password: string) =>
      signInWithEmailAndPassword(auth, email, password),
    google: () => signInWithPopup(auth, new GoogleAuthProvider()),
    /** Report the real delivery outcome on C26; never claim a send that failed. */
    verify: async () => {
      const user = auth.currentUser;
      if (!user) throw new AccountError("account/unavailable");
      const current = () => !closed && auth.currentUser === user;
      runtime.enroll(user.uid, { mail: "pending" });
      try {
        await sendEmailVerification(user, actionLink("/verify-email"));
      } catch (error) {
        if (current()) runtime.enroll(user.uid, { mail: "failed" });
        throw error;
      }
      if (current()) runtime.enroll(user.uid, { mail: "sent" });
    },
    reset: (email: string) =>
      sendPasswordResetEmail(auth, email, actionLink("/login")),
    signup: async (form: SignupForm) => {
      const { user } = await createUserWithEmailAndPassword(
        auth,
        form.email.trim(),
        form.password,
      );
      const { binding } = await enroll(user, api, form, {
        name: () =>
          updateProfile(user, {
            displayName: `${form.firstName.trim()} ${form.lastName.trim()}`,
          }),
        mail: () => sendEmailVerification(user, actionLink("/verify-email")),
        live: () => !closed && auth.currentUser === user,
        note: (update) => runtime.enroll(user.uid, update),
      });
      if (binding !== "ok")
        throw new AccountError(
          binding === "conflict" ? "account/conflict" : "account/unavailable",
        );
    },
    refresh: async () => {
      const user = auth.currentUser;
      lifecycle.pause();
      try {
        if (user) {
          await user.reload();
          if (!closed && auth.currentUser === user) await user.getIdToken(true);
        }
      } finally {
        if (!closed) await lifecycle.restore();
      }
    },
    logout: async () => {
      lifecycle.pause();
      try {
        await signOut(auth);
      } finally {
        if (!closed) await lifecycle.restore();
      }
    },
    dispose() {
      closed = true;
      off();
      lifecycle.dispose();
      runtime.dispose();
    },
  };
}

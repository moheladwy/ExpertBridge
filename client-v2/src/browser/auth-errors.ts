/** Never reveal whether an email exists beyond what Firebase already discloses at sign-up. */
const messages = new Map(
  Object.entries({
    "auth/invalid-credential": "Email or password is incorrect.",
    "auth/wrong-password": "Email or password is incorrect.",
    "auth/user-not-found": "Email or password is incorrect.",
    "auth/invalid-email": "Enter a valid email address.",
    "auth/user-disabled": "This account has been disabled.",
    "auth/too-many-requests":
      "Too many attempts. Wait a few minutes or reset your password.",
    "auth/network-request-failed": "Check your connection and try again.",
    "auth/email-already-in-use":
      "An account already exists for this email. Sign in instead.",
    "auth/weak-password":
      "Choose a stronger password: 12+ characters with uppercase, lowercase, a number and a symbol.",
    "auth/popup-blocked":
      "Your browser blocked the Google window. Allow pop-ups and try again.",
    "auth/popup-closed-by-user": "Google sign-in was cancelled.",
    "auth/cancelled-popup-request": "Google sign-in was cancelled.",
    "auth/account-exists-with-different-credential":
      "This email already uses a different sign-in method.",
    "auth/unauthorized-domain": "Sign-in is not available on this site.",
    "auth/operation-not-allowed": "This sign-in method is not available.",
    "auth/expired-action-code": "This link has expired. Request a new one.",
    "auth/invalid-action-code": "This link is invalid or was already used.",
    "auth/user-token-expired": "Your session has expired. Sign in again.",
    "onboarding/invalid":
      "Some topics could not be saved. Remove any custom topics and try again.",
    "account/conflict":
      "We could not set up your account. It may already exist with another sign-in method.",
    "account/unavailable": "We could not reach ExpertBridge. Try again.",
  }),
);

export function describeAuthError(error: unknown) {
  const code =
    error && typeof error === "object" && "code" in error
      ? String((error as { code: unknown }).code)
      : "";
  return (
    messages.get(code) ??
    "Could not complete this request. Check your details and try again."
  );
}

export class AccountError extends Error {
  constructor(readonly code: "account/conflict" | "account/unavailable") {
    super(code);
  }
}

import type { FetchBaseQueryError } from "@reduxjs/toolkit/query";
import type { SerializedError } from "@reduxjs/toolkit";

/** The API's 401 `code` when a valid session resolves to no single account that may delete its own content. */
export const OWNER_DELETE_VERIFICATION_REQUIRED_CODE = "account_verification_required";

/** Shown when the server cannot resolve the caller to an account that may delete its own content. */
export const OWNER_DELETE_UNAUTHORIZED_MESSAGE =
	"Your account needs verification before you can delete. Contact support.";

/** Shown for any other 401, e.g. an expired or invalid token. */
export const OWNER_DELETE_SESSION_EXPIRED_MESSAGE = "Your session expired. Please sign in again.";

function hasVerificationRequiredCode(data: unknown): boolean {
	return (
		typeof data === "object" &&
		data !== null &&
		(data as { code?: unknown }).code === OWNER_DELETE_VERIFICATION_REQUIRED_CODE
	);
}

/** Picks the toast text for a failed post or comment DELETE. */
export function ownerDeleteErrorMessage(
	error: FetchBaseQueryError | SerializedError | undefined,
	fallback: string
): string {
	if (!error || !("status" in error) || error.status !== 401) return fallback;
	return hasVerificationRequiredCode(error.data)
		? OWNER_DELETE_UNAUTHORIZED_MESSAGE
		: OWNER_DELETE_SESSION_EXPIRED_MESSAGE;
}

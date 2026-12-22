import { ApiFailure, failure, failureCopy } from "./api";
import type { Session } from "./session";

/**
 * OwnerDeleteContentEndpoint's coded refusal: a valid session that resolves to no deletable
 * account. The API sends it with 403 (#476); older APIs sent it with 401.
 */
export const verificationRequiredCode = "account_verification_required";
export class VerificationRequired extends ApiFailure {
  constructor() {
    super("denied");
  }
}
/** A 400 ValidationProblem mapped to form fields (Title -> title). */
export class FieldFailure extends ApiFailure {
  constructor(readonly fields: Record<string, string>) {
    super("invalid");
  }
}
export const verificationCopy =
  "Your account needs verification before you can delete. Contact support.";

const body = async (response: Response): Promise<unknown> => {
  try {
    return await response.json();
  } catch {
    return null;
  }
};
function fieldErrors(problem: unknown) {
  const errors =
    problem && typeof problem === "object"
      ? (problem as { errors?: unknown }).errors
      : null;
  const out: Record<string, string> = {};
  if (!errors || typeof errors !== "object") return out;
  for (const [key, value] of Object.entries(errors)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (typeof first !== "string" || !first.trim() || !key) continue;
    out[key.charAt(0).toLowerCase() + key.slice(1)] = first.slice(0, 300);
  }
  return out;
}

/** Like `requireOk`, but keeps the specific meaning the API puts in failure bodies. */
export async function settle(response: Response) {
  if (response.ok) return;
  if (response.status === 401 || response.status === 403) {
    const problem = await body(response);
    if (
      problem &&
      typeof problem === "object" &&
      (problem as { code?: unknown }).code === verificationRequiredCode
    )
      throw new VerificationRequired();
  }
  if (response.status === 400 || response.status === 422) {
    const fields = fieldErrors(await body(response));
    if (Object.keys(fields).length) throw new FieldFailure(fields);
  }
  throw new ApiFailure(failure(response.status));
}
export async function readJson(response: Response) {
  await settle(response);
  return response.json() as Promise<unknown>;
}

/** Safe copy for any failure, keeping verification-required apart from an expired session. */
export function describeFailure(error: unknown) {
  if (error instanceof VerificationRequired) return verificationCopy;
  if (error instanceof FieldFailure)
    return Object.values(error.fields)[0] ?? failureCopy.invalid;
  return error instanceof ApiFailure
    ? failureCopy[error.kind]
    : failureCopy.unavailable;
}

/**
 * Bounded recovery for idempotent reads: a 401, or the API's unprovisioned-session answer (419, or
 * a coded 409 that `accountState` maps to 419), may be a stale credential or an account that
 * is still being provisioned. Refresh the token and retry at most `attempts - 1` times. Writes
 * never use this: a lost reply is reconciled by reading, not by replaying.
 */
export const recoverRead = async <T>(
  session: Session | null,
  load: () => Promise<T>,
  { attempts = 3, pause = 250 }: { attempts?: number; pause?: number } = {},
): Promise<T> => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await load();
    } catch (error) {
      if (
        !session ||
        attempt >= attempts ||
        !(error instanceof ApiFailure) ||
        error.kind !== "reauth" ||
        error instanceof VerificationRequired
      )
        throw error;
      await session.token(true);
      await new Promise((resolve) => setTimeout(resolve, pause * attempt));
      session.assertCurrent();
    }
  }
};

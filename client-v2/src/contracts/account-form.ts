/** Mirrors the API's UpdateUserRequestValidator so the server never sees a form it will reject. */
const namePattern = /^[a-zA-Z\s'-]+$/;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type SignupInput = {
  firstName: string;
  lastName: string;
  email: string;
  password: string;
  confirmPassword: string;
};
export type SignupErrors = Partial<Record<keyof SignupInput, string>>;

export function nameError(label: string, value: string) {
  const name = value.trim();
  if (!name) return `Enter your ${label.toLowerCase()}.`;
  if (name.length > 256) return `${label} must be 256 characters or fewer.`;
  if (!namePattern.test(name))
    return `${label} can only use English letters, spaces, hyphens and apostrophes.`;
  return undefined;
}

export function emailError(value: string) {
  const email = value.trim();
  if (!email) return "Enter your email address.";
  if (
    email.length > 256 ||
    !emailPattern.test(email) ||
    email.includes("..") ||
    email.startsWith(".") ||
    email.endsWith(".")
  )
    return "Enter a valid email address.";
  return undefined;
}

export function passwordError(value: string) {
  if (value.length < 12) return "Use at least 12 characters.";
  if (value.length > 4096) return "Use 4096 characters or fewer.";
  if (!/[A-Z]/.test(value)) return "Add an uppercase letter.";
  if (!/[a-z]/.test(value)) return "Add a lowercase letter.";
  if (!/[0-9]/.test(value)) return "Add a number.";
  if (!/[^A-Za-z0-9]/.test(value)) return "Add a symbol.";
  return undefined;
}

export function validateSignup(input: SignupInput): SignupErrors {
  const errors: SignupErrors = {
    firstName: nameError("First name", input.firstName),
    lastName: nameError("Last name", input.lastName),
    email: emailError(input.email),
    password: passwordError(input.password),
    confirmPassword:
      input.confirmPassword !== input.password
        ? "Passwords do not match."
        : undefined,
  };
  for (const key of Object.keys(errors) as (keyof SignupErrors)[])
    if (!errors[key]) delete errors[key];
  return errors;
}

/** Split a provider display name into API-valid names; omit anything the API would reject. */
export function providerNames(displayName: string | null | undefined) {
  const parts = (displayName ?? "").trim().split(/\s+/).filter(Boolean);
  const firstName = parts[0];
  const lastName = parts.slice(1).join(" ");
  return {
    ...(firstName && !nameError("First name", firstName) ? { firstName } : {}),
    ...(lastName && !nameError("Last name", lastName) ? { lastName } : {}),
  };
}

/** Onboarding interests follow the legacy contract: lowercase English tag names. */
export function interestName(value: string) {
  const name = value.trim().replace(/\s+/g, " ").toLowerCase();
  if (!name || name.length > 64 || /\p{Cc}/u.test(name)) return undefined;
  return name;
}
export const minInterests = 5;
export const maxInterests = 20;

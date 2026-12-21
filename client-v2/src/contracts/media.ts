import { entityId } from "./entity";
import { trustedOrigin } from "./origin";

/**
 * Formats accepted by both API validators: GeneratePresignedUrlsRequestValidator (presign) and
 * MediaObjectRequestValidator (the media list on posts, jobs and comments). `image/jpg` passes the
 * first but not the second, so it is normalized to `image/jpeg` before either request.
 */
export const uploadFormats: ReadonlyMap<string, readonly string[]> = new Map([
  ["image/jpeg", ["jpg", "jpeg"]],
  ["image/png", ["png"]],
  ["image/gif", ["gif"]],
  ["image/webp", ["webp"]],
  ["video/mp4", ["mp4"]],
  ["video/webm", ["webm"]],
]);
export const uploadTypes = [...uploadFormats.keys()];
/** Picker filter: canonical types plus the extensions some platforms report without a type. */
export const uploadAccept = [
  ...uploadTypes,
  ...[...uploadFormats.values()].flat().map((e) => "." + e),
].join(",");
/** GeneratePresignedUrlsRequestValidator: at most ten files per request and per item. */
export const maxAttachments = 10;
/** GeneratePresignedUrlsRequestValidator.MaxFileSizeBytes (100 MiB). */
export const presignValidatorMaxBytes = 100 * 1024 * 1024;

export function normalizeContentType(type: string) {
  const t = type.trim().toLowerCase();
  return t === "image/jpg" ? "image/jpeg" : t;
}

/** The canonical content type for a local file, or null when either validator would reject it. */
export function uploadType(file: { name: string; type: string }) {
  const suffix = file.name.includes(".")
    ? file.name.split(".").pop()?.toLowerCase()
    : undefined;
  const type = normalizeContentType(file.type);
  return suffix && uploadFormats.get(type)?.includes(suffix) ? type : null;
}

/** Why a local file cannot be uploaded under `limit` bytes, or null when it can. */
export function fileProblem(
  file: { name: string; type: string; size: number },
  limit: number,
) {
  if (!uploadType(file)) return "use JPEG, PNG, GIF, WebP, MP4 or WebM";
  if (/\p{Cc}/u.test(file.name) || /[\\/<>:"|?*]/.test(file.name))
    return "rename the file without special characters";
  if (!file.size) return "the file is empty";
  if (file.size > limit)
    return `use files up to ${Math.floor(limit / (1024 * 1024))} MB`;
  return null;
}

/** Media list for a create request: every item complete, canonical and within the API limit. */
export function attachmentList(media: { key: string; type: string }[]) {
  if (media.length > maxAttachments) throw Error("Too many attachments");
  return media.map(({ key, type }) => {
    const canonical = normalizeContentType(type);
    if (!entityId(key) || !uploadFormats.has(canonical))
      throw Error("Invalid attachment");
    return { key, type: canonical };
  });
}

/**
 * Storage settings for presigned uploads. S3Service signs `Cache-Control`,
 * `x-amz-meta-cache-control` and `x-amz-meta-max-size` from AwsS3__CacheControl and
 * AwsS3__MaxFileSize, so the browser must send those exact deployed values. The local upload limit
 * is separate: the smaller of the presign validator limit and the signer limit.
 */
export type MediaPolicy = {
  storage: string;
  cacheControl: string;
  signedMaxSize: string;
  maxFileSize: number;
};

export type MediaSettings = {
  origin?: string;
  cacheControl?: string;
  maxSize?: string;
};

// Printable ASCII without surrounding whitespace: fetch and SigV4 both trim header values.
function headerValue(value: string) {
  if (
    !value.length ||
    value.length > 256 ||
    value.startsWith(" ") ||
    value.endsWith(" ")
  )
    return false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) return false;
  }
  return true;
}
// AwsSettings.MaxFileSize is a long rendered with ToString(): plain digits, no sign or padding.
const decimal = /^[1-9]\d{0,15}$/;

export function mediaPolicy(
  settings: MediaSettings,
): { ok: true; policy: MediaPolicy } | { ok: false; problems: string[] } {
  const problems: string[] = [];
  let storage = "";
  try {
    storage = trustedOrigin(settings.origin?.trim() || undefined);
  } catch {
    problems.push(
      "NEXT_PUBLIC_MEDIA_ORIGIN must be the HTTPS storage origin in presigned URLs",
    );
  }
  const cacheControl = settings.cacheControl ?? "";
  if (!headerValue(cacheControl))
    problems.push(
      "NEXT_PUBLIC_MEDIA_CACHE_CONTROL must equal the API's AwsS3__CacheControl",
    );
  const signedMaxSize = settings.maxSize ?? "";
  const limit = Number(signedMaxSize);
  if (!decimal.test(signedMaxSize) || !Number.isSafeInteger(limit))
    problems.push(
      "NEXT_PUBLIC_MEDIA_MAX_SIZE must equal the API's AwsS3__MaxFileSize in bytes",
    );
  if (problems.length) return { ok: false, problems };
  return {
    ok: true,
    policy: {
      storage,
      cacheControl,
      signedMaxSize,
      maxFileSize: Math.min(presignValidatorMaxBytes, limit),
    },
  };
}

const reservedSuffixes = [
  ".localhost",
  ".local",
  ".test",
  ".example",
  ".invalid",
  ".internal",
  ".home.arpa",
];
const reservedNames = ["example.com", "example.net", "example.org"];

/** True for loopback, private, link-local, unspecified or documentation IP literals. */
function privateAddress(host: string) {
  const v4 = host
    .match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/)
    ?.slice(1)
    .map(Number);
  if (v4) {
    const [a, b] = v4;
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }
  if (!host.startsWith("[")) return false;
  // Any IPv6 literal that is not plainly global unicast (2000::/3) is refused.
  return !/^\[[23][0-9a-f]{0,3}:/i.test(host) || /^\[2001:db8:/i.test(host);
}

/**
 * Why `input` cannot be a release origin, or null. Release builds talk to the approved deployed
 * services only: a bare HTTPS origin on a public host name, never loopback, a private address or
 * a reserved (test, example, invalid, local) name (#413 J2).
 */
export function releaseOriginProblem(name: string, input: string | undefined) {
  let url: URL;
  try {
    url = new URL(trustedOrigin(input?.trim() || undefined));
  } catch {
    return `${name} must be a bare HTTPS origin`;
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (url.protocol !== "https:") return `${name} must use HTTPS`;
  if (
    host === "localhost" ||
    privateAddress(host) ||
    reservedNames.some((n) => host === n || host.endsWith("." + n)) ||
    reservedSuffixes.some((s) => host.endsWith(s)) ||
    !host.includes(".")
  )
    return `${name} must be a public HTTPS host, not loopback, private or reserved (${host})`;
  return null;
}

/**
 * Settings every release build must compile in; used by next.config.ts. `fixture` (the explicit
 * EB_FIXTURE_BUILD=1 of the offline rehearsals) keeps the presence and exact-value checks but
 * allows their loopback API and reserved storage names; such an artifact is never deployed.
 */
export function releaseProblems(
  env: Record<string, string | undefined>,
  { fixture = false }: { fixture?: boolean } = {},
) {
  const settings = new Map(Object.entries(env));
  const problems = [
    "NEXT_PUBLIC_API_URL",
    "NEXT_PUBLIC_FIREBASE_API_KEY",
    "NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN",
    "NEXT_PUBLIC_FIREBASE_APP_ID",
    "NEXT_PUBLIC_FIREBASE_PROJECT_ID",
  ]
    .filter((name) => !settings.get(name)?.trim())
    .map((name) => name + " is required");
  if (env.NEXT_PUBLIC_API_URL?.trim())
    try {
      trustedOrigin(env.NEXT_PUBLIC_API_URL.trim());
    } catch {
      problems.push("NEXT_PUBLIC_API_URL must be a bare HTTPS origin");
    }
  const media = mediaPolicy({
    origin: env.NEXT_PUBLIC_MEDIA_ORIGIN,
    cacheControl: env.NEXT_PUBLIC_MEDIA_CACHE_CONTROL,
    maxSize: env.NEXT_PUBLIC_MEDIA_MAX_SIZE,
  });
  if (!media.ok) problems.push(...media.problems);
  if (!fixture)
    for (const name of ["NEXT_PUBLIC_API_URL", "NEXT_PUBLIC_MEDIA_ORIGIN"]) {
      const value = settings.get(name);
      const problem = value?.trim() ? releaseOriginProblem(name, value) : null;
      if (problem && !problems.some((p) => p.startsWith(name)))
        problems.push(problem);
    }
  return problems;
}

import { entityId } from "../contracts/entity";
import { trustedOrigin } from "../contracts/origin";
import {
  attachmentList,
  presignValidatorMaxBytes,
  uploadType,
} from "../contracts/media";
import { ApiFailure } from "./api";
import type { Transport } from "./project-store";
import type { Session } from "./session";

/** The media list for a create request, or an `invalid` failure before anything is sent. */
export function mediaBody(media: { key: string; type: string }[]) {
  try {
    return attachmentList(media);
  } catch {
    throw new ApiFailure("invalid");
  }
}

export type UploadTarget = {
  api: string;
  storage: string;
  /** Fallback for an API that doesn't return signed headers: exact AwsS3__CacheControl. */
  cacheControl?: string;
  /** Fallback for an API that doesn't return signed headers: the signed x-amz-meta-max-size. */
  signedMaxSize?: string;
  /** Local upload limit in bytes, checked before anything is sent. */
  maxFileSize?: number;
};

export type UploadPhase = "preparing" | "sending";

// A returned signed value: printable ASCII without surrounding space, within S3's 2 KB metadata
// limit (a percent-encoded international file name easily exceeds the 256 used for settings).
function signedValue(value: string) {
  if (!value.length || value.length > 2048) return false;
  if (value.startsWith(" ") || value.endsWith(" ")) return false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) return false;
  }
  return true;
}

/** Presign one file, then PUT it directly to storage. Resolves with the object key. */
export async function upload(
  session: Session,
  origins: UploadTarget,
  file: File,
  cancel: AbortSignal,
  send: Transport = fetch,
  phase: (now: UploadPhase) => void = () => {},
) {
  const api = trustedOrigin(origins.api);
  const storage = trustedOrigin(origins.storage);
  // Validators accept image/jpeg everywhere but image/jpg only at presign: send the canonical type.
  const type = uploadType(file);
  const suffix = file.name.split(".").pop()?.toLowerCase();
  if (
    !session.emailVerified ||
    !type ||
    !suffix ||
    /\p{Cc}/u.test(file.name) ||
    /[\\/<>:"|?*]/.test(file.name) ||
    !file.size ||
    file.size > presignValidatorMaxBytes
  )
    throw Error("Unsupported file");
  const { maxFileSize, cacheControl, signedMaxSize } = origins;
  if (
    maxFileSize !== undefined &&
    (!Number.isSafeInteger(maxFileSize) || file.size > maxFileSize)
  )
    throw Error("Unsupported file size");
  // Use one metadata record for the API request and the corresponding signed PUT.
  const metadata = {
    contentType: type,
    type: type.split("/")[0],
    // A non-ASCII name cannot be sent directly in a Fetch header.
    name: encodeURIComponent(file.name),
    size: file.size,
    extension: "." + suffix,
  };
  const signal = AbortSignal.any([
    session.signal,
    cancel,
    AbortSignal.timeout(120000),
  ]);
  const options: RequestInit = {
    signal,
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    cache: "no-store",
  };
  signal.throwIfAborted();
  phase("preparing");
  const token = await session.token();
  signal.throwIfAborted();
  const res = await send(
    new Request(api + "/api/media/generate-urls", {
      ...options,
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ files: [metadata] }),
    }),
  );
  signal.throwIfAborted();
  if (!res.ok) throw Error("Could not prepare upload");
  const result = await res.json();
  signal.throwIfAborted();
  if (
    !Array.isArray(result) ||
    result.length !== 1 ||
    !entityId(result[0]?.key) ||
    typeof result[0]?.url !== "string"
  )
    throw Error("Invalid upload response");
  const { key, url } = result[0];
  const target = URL.parse(url);
  if (
    !target ||
    target.origin !== storage ||
    target.username ||
    target.password ||
    target.hash ||
    !target.pathname.endsWith("/" + key)
  )
    throw Error("Unexpected storage target");
  const headers = new Headers({ "Content-Type": type });
  // The API returns the exact values it signed (#477); echo those. Any returned value must be a
  // safe header value, or nothing is sent.
  const returned = new Map<string, string>();
  const sent: unknown = result[0].headers;
  if (sent != null) {
    if (typeof sent !== "object" || Array.isArray(sent))
      throw Error("Invalid upload response");
    for (const [name, value] of Object.entries(sent)) {
      if (typeof value !== "string" || !signedValue(value))
        throw Error("Invalid signed header value");
      returned.set(name.toLowerCase(), value);
    }
  }
  // Without returned values: header names come from the presigner and values only from our own
  // validated inputs, so a value the signer used but this build doesn't know fails here, not as
  // an S3 403.
  const allowed = new Map<string, string | undefined>([
    ["cache-control", cacheControl],
    ["x-amz-meta-file-name", metadata.name],
    ["x-amz-meta-file-size", String(metadata.size)],
    ["x-amz-meta-file-type", metadata.type],
    ["x-amz-meta-file-extension", metadata.extension],
    ["x-amz-meta-file-key", key],
    ["x-amz-meta-cache-control", cacheControl],
    ["x-amz-meta-max-size", signedMaxSize],
  ]);
  const signed = target.searchParams.get("X-Amz-SignedHeaders");
  if (signed !== null) {
    for (const name of signed.split(";")) {
      if (name === "host" || name === "content-type") continue;
      // A response with headers is used alone: a missing value fails rather than mixing in settings.
      const value = sent != null ? returned.get(name) : allowed.get(name);
      if (!value) throw Error("Missing or unsupported signed header");
      headers.set(name, value);
    }
  }
  phase("sending");
  const put = await send(
    new Request(target, { ...options, method: "PUT", body: file, headers }),
  );
  signal.throwIfAborted();
  if (!put.ok) throw Error("Storage did not confirm the upload");
  return key as string;
}

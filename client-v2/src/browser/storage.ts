import { entityId } from "../contracts/entity";
import { trustedOrigin } from "../contracts/origin";
import type { Transport } from "./project-store";
import type { Session } from "./session";
const formats = new Map([
  ["image/png", ["png"]],
  ["image/jpeg", ["jpeg", "jpg"]],
  ["image/webp", ["webp"]],
  ["video/mp4", ["mp4"]],
  ["video/webm", ["webm"]],
]);
export async function upload(
  session: Session,
  origins: {
    api: string;
    storage: string;
    cacheControl?: string;
    maxFileSize?: number;
  },
  file: File,
  cancel: AbortSignal,
  send: Transport = fetch,
) {
  const api = trustedOrigin(origins.api);
  const storage = trustedOrigin(origins.storage);
  const suffix = file.name.split(".").pop()?.toLowerCase();
  if (
    !session.emailVerified ||
    !suffix ||
    !file.name.includes(".") ||
    /\p{Cc}/u.test(file.name) ||
    !formats.get(file.type)?.includes(suffix) ||
    /[\\/<>:"|?*]/.test(file.name) ||
    !file.size ||
    file.size > 100 * 1024 * 1024
  )
    throw Error("Unsupported file");
  const { maxFileSize, cacheControl } = origins;
  if (
    maxFileSize !== undefined &&
    (!Number.isSafeInteger(maxFileSize) || file.size > maxFileSize)
  )
    throw Error("Unsupported file size");
  // Use one metadata record for the API request and the corresponding signed PUT.
  const metadata = {
    contentType: file.type,
    type: file.type.split("/")[0],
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
  const headers = new Headers({ "Content-Type": file.type });
  if (cacheControl) headers.set("Cache-Control", cacheControl);
  // Header names come from the presigner; values only from our own validated inputs.
  const allowed = new Map<string, string | undefined>([
    ["x-amz-meta-file-name", metadata.name],
    ["x-amz-meta-file-size", String(metadata.size)],
    ["x-amz-meta-file-type", metadata.type],
    ["x-amz-meta-file-extension", metadata.extension],
    ["x-amz-meta-file-key", key],
    ["x-amz-meta-cache-control", cacheControl],
    ["x-amz-meta-max-size", maxFileSize?.toString()],
  ]);
  const signed = target.searchParams.get("X-Amz-SignedHeaders");
  if (signed !== null) {
    for (const name of signed.split(";")) {
      if (
        name === "host" ||
        name === "content-type" ||
        (name === "cache-control" && cacheControl)
      )
        continue;
      const value = allowed.get(name);
      if (!value) throw Error("Missing or unsupported signed header");
      headers.set(name, value);
    }
  }
  const put = await send(
    new Request(target, { ...options, method: "PUT", body: file, headers }),
  );
  signal.throwIfAborted();
  if (!put.ok) throw Error("Storage did not confirm the upload");
  return key as string;
}
